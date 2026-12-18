/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
var __webpack_exports__ = {};
// This entry needs to be wrapped in an IIFE because it uses a non-standard name for the exports (exports).
(() => {
var exports = __webpack_exports__;
/*!****************!*\
  !*** ./app.ts ***!
  \****************/

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.handler = void 0;
// the error's elaboration ("Types of parameters...") arrives in the diagnostic's message chain
const handler = (options) => {
    console.log(options.name);
};
exports.handler = handler;

})();

/******/ })()
;