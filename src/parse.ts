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
 * Rewrites percent-encoded brackets (`%5B`, `%5D`, either case) in keys to
 * literal brackets, so the scanner doesn't need to look for them per character.
 * Values are left untouched.
 */
function decodeKeyBrackets(
  input: string,
  charDelimiter: number,
  start: number
): string {
  let result = '';
  let last = start;
  let inKey = true;

  for (let i = start; i < input.length; i++) {
    const c = input.charCodeAt(i);

    if (c === charDelimiter) {
      inKey = true;
    } else if (c === 61) {
      inKey = false;
    } else if (c === 37 && inKey && input.charCodeAt(i + 1) === 53) {
      const next = input.charCodeAt(i + 2) | 32;
      if (next === 98 || next === 100) {
        result += input.substring(last, i) + (next === 98 ? '[' : ']');
        last = i + 3;
        i += 2;
      }
    }
  }

  return input.substring(0, start) + result + input.substring(last);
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
  const isBracketNesting =
    nesting && (nestingSyntax === 'index' || isJsNestingSyntax);

  // Optimization: Use new Empty() instead of Object.create(null) for performance
  // v8 has a better optimization for initializing functions compared to Object
  const result = new Empty();

  if (typeof input !== 'string') {
    return result;
  }

  const createdArrays: unknown[][] | undefined =
    allowSparseArrays || !nesting ? undefined : [];

  let inputLength = input.length;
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
  let prevChar = -1;

  // Have a boundary of input.length + 1 to access last pair inside the loop.
  for (let i = 0; i < inputLength + 1; i++) {
    c = i !== inputLength ? input.charCodeAt(i) : charDelimiter;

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
          arrayRepeatBracketIndex = prevIndex;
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

        keySeparatorIndex = i;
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

        keySeparatorIndex = i;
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
      } else if (
        isBracketNesting &&
        input.charCodeAt(i + 1) === 53 &&
        ((input.charCodeAt(i + 2) | 32) === 98 ||
          (input.charCodeAt(i + 2) | 32) === 100)
      ) {
        // Percent-encoded brackets (`%5B`, `%5D`) in keys are brackets.
        // Nothing before `i` changes, so rewrite the rest and re-read `i`.
        input = decodeKeyBrackets(input, charDelimiter, i);
        inputLength = input.length;
        i--;
        continue;
      } else {
        shouldDecodeKey = true;
      }
    }

    prevIndex = i;
    prevChar = c;
  }

  // its fine we allocated the sparse arrays since they wont take up much
  // memory, and huge indices just push it into object mode in v8.
  // here we then do the check and truncate at the first undefined index
  if (createdArrays !== undefined && createdArrays.length !== 0) {
    truncateSparseArrays(createdArrays);
  }

  return result;
}
