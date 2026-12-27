/**
 * Raise this whenever the seed changes. A device installs the seed again when its stored version
 * is lower. It lives apart from the seed so that reading it does not load every food name.
 */
export const GLOBAL_TAXONOMY_SEED_VERSION = 2 as const;
