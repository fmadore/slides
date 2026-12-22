/** Command-line parsing shared by every Node tool. */

/** Reject a mistyped option instead of ignoring it: `--deck x` used to run
 *  every deck. `valued` options take the next argument; `flags` stand alone. */
export function checkArgs(args, { valued = [], flags = [] } = {}) {
  for (let i = 0; i < args.length; i++) {
    if (flags.includes(args[i])) continue;
    if (!valued.includes(args[i])) throw new Error(`unknown argument: ${args[i]}`);
    valueArg(args.slice(i), args[i]);   // a missing value is reported here
    i++;
  }
  return args;
}

export function valueArg(args, name, dflt = undefined) {
  const i = args.indexOf(name);
  if (i < 0) return dflt;
  if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
    throw new Error(`${name} requires a value`);
  }
  return args[i + 1];
}

export function intArg(args, name, dflt) {
  const raw = valueArg(args, name, String(dflt));
  const value = Number(raw);
  if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

/** A comma-separated option as trimmed names, or null when it is not given. */
export function listArg(args, name) {
  const raw = valueArg(args, name, null);
  if (raw === null) return null;
  const names = raw.split(',').map(item => item.trim());
  if (names.some(item => !item)) throw new Error(`${name} has an empty slug`);
  return names;
}

/** Which decks and posters a run covers: naming only one kind skips the other. */
export function selection(args) {
  const decks = listArg(args, '--decks'), posters = listArg(args, '--posters');
  return { decks: decks || (posters ? [] : null), posters: posters || (decks ? [] : null) };
}
