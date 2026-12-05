// Run: node product/tests/joblib.test.js
"use strict";
var assert = require("assert");
var L = require("../../job-ext/lib.js");

assert.strictEqual(L.siteKey("https://www.higgsfield.ai/sign-in"), "higgsfield.ai");
assert.strictEqual(L.siteKey("https://accounts.higgsfield.ai/x"), "higgsfield.ai");
assert.strictEqual(L.siteKey("https://higgsfield.ai"), "higgsfield.ai");
assert.strictEqual(L.siteKey("https://foo.example.co.uk/"), "example.co.uk");
assert.strictEqual(L.siteKey("file:///tmp/a.html"), "file:");
assert.strictEqual(L.siteKey("not a url"), "");
assert.ok(L.sameSite("https://higgsfield.ai/", "https://www.higgsfield.ai/auth"));
assert.ok(!L.sameSite("https://a.com/", "https://b.com/"));
assert.ok(!L.sameSite("", ""));
assert.strictEqual(L.norm("  Sign   IN \n"), "sign in");
console.log("joblib.test.js: all passed");
