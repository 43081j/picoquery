import {getDeepObject, truncateSparseArrays} from './object-util.js';
import {
  type Options,
  type DeserializeKeyFunction,
  type DeserializeValueFunction,
  defaultOptions
} from './shared.js';
import {decodeURIComponent} from './decode-uri-component.js';

export type ParsedQuery = Record<PropertyKey, unknown>;
export type ParseOptions = Partial<Options>;

export const numberKeyDeserializer: DeserializeKeyFunction = (key) => {
  const asNumber = Number(key);
  if (!Number.isNaN(asNumber)) {
    return asNumber;
  }
  return key;
};

export const numberValueDeserializer: DeserializeValueFunction = (value) => {
  const asNumber = Number(value);
  if (!Number.isNaN(asNumber)) {
    return asNumber;
  }
  return value;
};

const regexPlus = /\+/g;
const Empty = function () {} as unknown as {new (): ParsedQuery};
Empty.prototype = Object.create(null);

function computeKeySlice(
  input: string,
  startIndex: number,
  endIndex: number,
  keyHasPlus: boolean,
  shouldDecodeKey: boolean
): string {
  let chunk = input.substring(startIndex, endIndex);

  if (keyHasPlus) {
    chunk = chunk.replace(regexPlus, ' ');
  }

  if (shouldDecodeKey) {
    chunk = decodeURIComponent(chunk) || chunk;
  }

  return chunk;
}

/**
 * Parses a query string into an object
 * @param {string} input
 * @param {ParseOptions=} options
 */
export function parse(input: string, options?: ParseOptions): ParsedQuery {
  const {
    valueDeserializer = defaultOptions.valueDeserializer,
    keyDeserializer = defaultOptions.keyDeserializer,
    arrayRepeatSyntax = defaultOptions.arrayRepeatSyntax,
    nesting = defaultOptions.nesting,
    arrayRepeat = defaultOptions.arrayRepeat,
    nestingSyntax = defaultOptions.nestingSyntax,
    delimiter = defaultOptions.delimiter,
    allowSparseArrays = defaultOptions.allowSparseArrays
  } = options ?? {};
  const charDelimiter =
    typeof delimiter === 'string' ? delimiter.charCodeAt(0) : delimiter;
  const isJsNestingSyntax = nestingSyntax === 'js';

  // Optimization: Use new Empty() instead of Object.create(null) for performance
  // v8 has a better optimization for initializing functions compared to Object
  const result = new Empty();

  if (typeof input !== 'string') {
    return result;
  }

  const createdArrays: unknown[][] | undefined =
    allowSparseArrays || !nesting ? undefined : [];

  const inputLength = input.length;
  let value = '';
  let startingIndex = -1;
  let equalityIndex = -1;
  let keySeparatorIndex = -1;
  let currentObj = result;
  let lastKey: PropertyKey | undefined = undefined;
  let currentKey: PropertyKey = '';
  let keyChunk = '';
  let shouldDecodeKey = false;
  let shouldDecodeValue = false;
  let keyHasPlus = false;
  let valueHasPlus = false;
  let keyIsDot = false;
  let hasBothKeyValuePair = false;
  let c = 0;
  let arrayRepeatBracketIndex = -1;
  let prevIndex = -1;
  let prevStart = -1;
  let prevChar = -1;
  let tokenEnd = 0;

  // Have a boundary of input.length + 1 to access last pair inside the loop.
  for (let i = 0; i < inputLength + 1; i++) {
    c = i !== inputLength ? input.charCodeAt(i) : charDelimiter;
    tokenEnd = i;

    // Treat encoded brackets ('%5B' and '%5D') in keys as literal brackets
    if (
      c === 37 &&
      equalityIndex <= startingIndex &&
      i + 2 < inputLength &&
      input.charCodeAt(i + 1) === 53
    ) {
      const nextChar = input.charCodeAt(i + 2) | 0x20;
      if (nextChar === 98) {
        c = 91;
        tokenEnd = i + 2;
      } else if (nextChar === 100) {
        c = 93;
        tokenEnd = i + 2;
      }
    }

    // Handle '&' and end of line to pass the current values to result
    if (c === charDelimiter) {
      hasBothKeyValuePair = equalityIndex > startingIndex;

      // Optimization: Reuse equality index to store the end of key
      if (!hasBothKeyValuePair) {
        equalityIndex = i;
      }

      if (keySeparatorIndex !== equalityIndex - 1) {
        keyChunk = computeKeySlice(
          input,
          keySeparatorIndex + 1,
          arrayRepeatBracketIndex > -1
            ? arrayRepeatBracketIndex
            : equalityIndex,
          keyHasPlus,
          shouldDecodeKey
        );

        currentKey = keyDeserializer(keyChunk);
        if (lastKey !== undefined) {
          currentObj = getDeepObject(
            currentObj,
            lastKey,
            currentKey,
            isJsNestingSyntax && keyIsDot,
            undefined,
            createdArrays
          );
        }
      }

      // Add key/value pair only if the range size is greater than 1; a.k.a. contains at least "="
      if (hasBothKeyValuePair || currentKey !== '') {
        if (hasBothKeyValuePair) {
          value = input.slice(equalityIndex + 1, i);

          if (valueHasPlus) {
            value = value.replace(regexPlus, ' ');
          }

          if (shouldDecodeValue) {
            value = decodeURIComponent(value) || value;
          }
        }

        const newValue = valueDeserializer(value, currentKey);
        if (arrayRepeat) {
          const currentValue = currentObj[currentKey];
          if (currentValue === undefined) {
            if (arrayRepeatBracketIndex > -1) {
              currentObj[currentKey] = [newValue];
            } else {
              currentObj[currentKey] = newValue;
            }
          }
          // Optimization: value.pop is faster than Array.isArray(value)
          else if ((currentValue as unknown[]).pop) {
            (currentValue as unknown[]).push(newValue);
          } else {
            currentObj[currentKey] = [currentValue, newValue];
          }
        } else currentObj[currentKey] = newValue;
      }

      // Reset reading key value pairs
      value = '';
      startingIndex = i;
      equalityIndex = i;
      shouldDecodeKey = false;
      shouldDecodeValue = false;
      keyHasPlus = false;
      valueHasPlus = false;
      keyIsDot = false;
      arrayRepeatBracketIndex = -1;
      keySeparatorIndex = i;
      currentObj = result;
      lastKey = undefined;
      currentKey = '';
    }
    // Check ']'
    else if (c === 93) {
      if (arrayRepeat && arrayRepeatSyntax === 'bracket') {
        if (prevChar === 91) {
          arrayRepeatBracketIndex = prevStart;
        }
      }

      if (
        nesting &&
        (nestingSyntax === 'index' || isJsNestingSyntax) &&
        equalityIndex <= startingIndex
      ) {
        if (keySeparatorIndex !== prevIndex) {
          keyChunk = computeKeySlice(
            input,
            keySeparatorIndex + 1,
            i,
            keyHasPlus,
            shouldDecodeKey
          );

          currentKey = keyDeserializer(keyChunk);
          if (lastKey !== undefined) {
            currentObj = getDeepObject(
              currentObj,
              lastKey,
              currentKey,
              undefined,
              undefined,
              createdArrays
            );
          }
          lastKey = currentKey;
          keyHasPlus = false;
          shouldDecodeKey = false;
        }

        keySeparatorIndex = tokenEnd;
        keyIsDot = false;
      }
    }
    // Check '.'
    else if (c === 46) {
      if (
        nesting &&
        (nestingSyntax === 'dot' || isJsNestingSyntax) &&
        equalityIndex <= startingIndex
      ) {
        if (keySeparatorIndex !== prevIndex) {
          keyChunk = computeKeySlice(
            input,
            keySeparatorIndex + 1,
            i,
            keyHasPlus,
            shouldDecodeKey
          );

          currentKey = keyDeserializer(keyChunk);
          if (lastKey !== undefined) {
            currentObj = getDeepObject(
              currentObj,
              lastKey,
              currentKey,
              isJsNestingSyntax,
              undefined,
              createdArrays
            );
          }
          lastKey = currentKey;

          keyHasPlus = false;
          shouldDecodeKey = false;
        }

        keyIsDot = true;
        keySeparatorIndex = i;
      }
    }
    // Check '['
    else if (c === 91) {
      if (
        nesting &&
        (nestingSyntax === 'index' || isJsNestingSyntax) &&
        equalityIndex <= startingIndex
      ) {
        if (keySeparatorIndex !== prevIndex) {
          keyChunk = computeKeySlice(
            input,
            keySeparatorIndex + 1,
            i,
            keyHasPlus,
            shouldDecodeKey
          );

          currentKey = keyDeserializer(keyChunk);
          if (isJsNestingSyntax && lastKey !== undefined) {
            currentObj = getDeepObject(
              currentObj,
              lastKey,
              currentKey,
              isJsNestingSyntax,
              undefined,
              createdArrays
            );
          }
          lastKey = currentKey;

          keyHasPlus = false;
          shouldDecodeKey = false;
          keyIsDot = false;
        }

        keySeparatorIndex = tokenEnd;
      }
    }
    // Check '='
    else if (c === 61) {
      if (equalityIndex <= startingIndex) {
        equalityIndex = i;
      }
      // If '=' character occurs again, we should decode the input.
      else {
        shouldDecodeValue = true;
      }
    }
    // Check '+', and remember to replace it with empty space.
    else if (c === 43) {
      if (equalityIndex > startingIndex) {
        valueHasPlus = true;
      } else {
        keyHasPlus = true;
      }
    }
    // Check '%' character for encoding
    else if (c === 37) {
      if (equalityIndex > startingIndex) {
        shouldDecodeValue = true;
      } else {
        shouldDecodeKey = true;
      }
    }

    // Encoded bracket which wasn't used as a separator stays in the key
    if (tokenEnd !== i && keySeparatorIndex !== tokenEnd) {
      shouldDecodeKey = true;
    }

    prevStart = i;
    prevIndex = tokenEnd;
    prevChar = c;
    i = tokenEnd;
  }

  // its fine we allocated the sparse arrays since they wont take up much
  // memory, and huge indices just push it into object mode in v8.
  // here we then do the check and truncate at the first undefined index
  if (createdArrays !== undefined && createdArrays.length !== 0) {
    truncateSparseArrays(createdArrays);
  }

  return result;
}
