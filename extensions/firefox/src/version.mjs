/** Builds are numbered by the minutes since this time, so a build in a later minute has a higher version. */
const BUILD_EPOCH = Date.UTC(2026, 0, 1);

/**
 * The build number at a time: whole minutes since 2026-01-01 UTC.
 * @param {number} now
 * @returns {number}
 */
export function buildNumber(now) {
  return Math.floor((now - BUILD_EPOCH) / 60_000);
}

/**
 * Why addons.mozilla.org would refuse to sign `version`, given the versions already released, or null. It signs each version once,
 * and a version lower than the last signed one would not update an installed copy.
 * @param {string} version
 * @param {string[]} signedVersions
 * @returns {string | null}
 */
export function signingRefusal(version, signedVersions) {
  if (signedVersions.includes(version)) {
    return `Version ${version} is already signed. Builds in the same minute get the same version: wait a minute and sign again.`;
  }

  const newer = signedVersions.find((signed) => compareVersions(signed, version) > 0);

  return newer === undefined ? null : `Version ${version} is lower than the signed version ${newer}. Check the clock.`;
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);

  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);

    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
}
