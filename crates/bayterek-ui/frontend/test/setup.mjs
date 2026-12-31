// The few things of a browser that the pure modules ask for when they load.
globalThis.localStorage = { getItem: () => "en", setItem() {} };
