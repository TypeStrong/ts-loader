/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ "./b.ts"
/*!**************!*\
  !*** ./b.ts ***!
  \**************/
(__unused_webpack_module, exports, __webpack_require__) {


Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.b = void 0;
const c_1 = __webpack_require__(/*! ./c */ "./c.ts");
exports.b = c_1.c;


/***/ },

/***/ "./c.ts"
/*!**************!*\
  !*** ./c.ts ***!
  \**************/
(__unused_webpack_module, exports) {


Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.c = void 0;
exports.c = 'changed';


/***/ }

/******/ 	});
/************************************************************************/
/******/ 	// The module cache
/******/ 	var __webpack_module_cache__ = {};
/******/ 	
/******/ 	// The require function
/******/ 	function __webpack_require__(moduleId) {
/******/ 		// Check if module is in cache
/******/ 		var cachedModule = __webpack_module_cache__[moduleId];
/******/ 		if (cachedModule !== undefined) {
/******/ 			return cachedModule.exports;
/******/ 		}
/******/ 		// Create a new module (and put it into the cache)
/******/ 		var module = __webpack_module_cache__[moduleId] = {
/******/ 			// no module.id needed
/******/ 			// no module.loaded needed
/******/ 			exports: {}
/******/ 		};
/******/ 	
/******/ 		// Execute the module function
/******/ 		if (!(moduleId in __webpack_modules__)) {
/******/ 			delete __webpack_module_cache__[moduleId];
/******/ 			var e = new Error("Cannot find module '" + moduleId + "'");
/******/ 			e.code = 'MODULE_NOT_FOUND';
/******/ 			throw e;
/******/ 		}
/******/ 		__webpack_modules__[moduleId](module, module.exports, __webpack_require__);
/******/ 	
/******/ 		// Return the exports of the module
/******/ 		return module.exports;
/******/ 	}
/******/ 	
/************************************************************************/
let __webpack_exports__ = {};
// This entry needs to be wrapped in an IIFE because it needs to be isolated against other entry modules.
(() => {
let exports = {};
/*!****************!*\
  !*** ./dep.ts ***!
  \****************/

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.dep = void 0;
const b_1 = __webpack_require__(/*! ./b */ "./b.ts");
exports.dep = b_1.b;

})();

// This entry needs to be wrapped in an IIFE because it needs to be isolated against other entry modules.
(() => {
let exports = __webpack_exports__;
/*!*********************!*\
  !*** ./dep.ts?copy ***!
  \*********************/

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.dep = void 0;
const b_1 = __webpack_require__(/*! ./b */ "./b.ts");
exports.dep = b_1.b;

})();

/******/ })()
;