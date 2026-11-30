const { describe, expect, test } = require("bun:test");
const { chromeCandidates, removeUserDataDir } = require("./helpers/chrome.js");

describe("chromeCandidates", () => {
  test("detects standard Windows Chrome paths without CHROME_PATH", () => {
    const winChrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const localChrome = "C:\\Users\\Test\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
    const whichCalls = [];
    const found = chromeCandidates({
      env: { LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local" },
      platform: "win32",
      exists: (p) => p === winChrome || p === localChrome,
      which: (bin) => {
        whichCalls.push(bin);
        return "";
      },
    });
    expect(found).toEqual([winChrome, localChrome]);
    expect(whichCalls).toEqual([]);
  });

  test("prefers CHROME_PATH first and deduplicates matches", () => {
    const winChrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const found = chromeCandidates({
      env: { CHROME_PATH: winChrome },
      platform: "win32",
      exists: (p) => p === winChrome,
    });
    expect(found).toEqual([winChrome]);
  });

  test("checks Unix binaries via which on Linux", () => {
    const found = chromeCandidates({
      env: {},
      platform: "linux",
      exists: () => false,
      which: (bin) => (bin === "google-chrome" ? "/usr/bin/google-chrome" : ""),
    });
    expect(found).toEqual(["/usr/bin/google-chrome"]);
  });

  test("checks macOS Chrome app bundle before PATH binaries", () => {
    const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const found = chromeCandidates({
      env: {},
      platform: "darwin",
      exists: (p) => p === macChrome,
      which: (bin) => (bin === "chromium" ? "/opt/homebrew/bin/chromium" : ""),
    });
    expect(found).toEqual([macChrome, "/opt/homebrew/bin/chromium"]);
  });
});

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
