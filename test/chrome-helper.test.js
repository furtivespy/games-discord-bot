const { describe, expect, test } = require("bun:test");
const { removeUserDataDir } = require("./helpers/chrome.js");

describe("removeUserDataDir", () => {
  test("does nothing when dir is falsy", () => {
    let called = false;
    removeUserDataDir(null, () => {
      called = true;
    });
    removeUserDataDir("", () => {
      called = true;
    });
    expect(called).toBe(false);
  });

  test("removes dir with recursive, force, and retry options", () => {
    const calls = [];
    removeUserDataDir("/tmp/chrome-dir", (target, options) => {
      calls.push({ target, options });
    });
    expect(calls).toEqual([
      {
        target: "/tmp/chrome-dir",
        options: { recursive: true, force: true, maxRetries: 5, retryDelay: 50 },
      },
    ]);
  });

  test("ignores transient Windows lock errors (EBUSY, EPERM, ENOTEMPTY)", () => {
    for (const code of ["EBUSY", "EPERM", "ENOTEMPTY"]) {
      expect(() =>
        removeUserDataDir("/tmp/chrome-dir", () => {
          const err = new Error(`${code}: locked`);
          err.code = code;
          throw err;
        })
      ).not.toThrow();
    }
  });

  test("rethrows unexpected non-lock errors", () => {
    expect(() =>
      removeUserDataDir("/tmp/chrome-dir", () => {
        const err = new Error("EINVAL: invalid argument");
        err.code = "EINVAL";
        throw err;
      })
    ).toThrow("EINVAL: invalid argument");
  });
});
