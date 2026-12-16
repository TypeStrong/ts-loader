'use strict';

const assert = require('assert');
const { makeResolver } = require('../dist/resolver');

const resolve = makeResolver({});
assert.strictEqual(resolve('/src', './dependency'), false);
assert.strictEqual(resolve({}, '/src', './dependency'), false);
