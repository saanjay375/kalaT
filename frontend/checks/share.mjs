import {isDeepStrictEqual} from 'node:util'

// Don't attach either URL to an assertion error or its diagnostic properties.
export function checkShareValue(actual, expected) {
  if (!isDeepStrictEqual(actual, expected)) throw new Error('Unexpected share value')
}
