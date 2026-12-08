/******/ (() => { // webpackBootstrap
// This entry needs to be wrapped in an IIFE because it needs to be in strict mode.
(() => {
"use strict";

// UNUSED EXPORTS: count

;// ./types.ts
const zero = 0;

;// ./app.ts

const count = 'one';
console.log(zero);

})();

// This entry needs to be wrapped in an IIFE because it needs to be isolated against other entry modules.
(() => {
console.log('other, edited a third time');

})();

/******/ })()
;