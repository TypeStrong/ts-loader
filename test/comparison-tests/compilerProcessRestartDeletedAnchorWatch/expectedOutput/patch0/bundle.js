/******/ (() => { // webpackBootstrap
/******/ 	var __webpack_modules__ = ({

/***/ "./a.ts"
/*!**************!*\
  !*** ./a.ts ***!
  \**************/
(__unused_webpack_module, exports) {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.a = void 0;
exports.a = 2;


/***/ },

/***/ "./app.ts"
/*!****************!*\
  !*** ./app.ts ***!
  \****************/
(__unused_webpack_module, exports, __webpack_require__) {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.app = void 0;
const far_1 = __webpack_require__(/*! ./far */ "./far.ts");
exports.app = far_1.far;


/***/ },

/***/ "./dep.ts"
/*!****************!*\
  !*** ./dep.ts ***!
  \****************/
(__unused_webpack_module, exports) {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.dep = void 0;
exports.dep = 'one';


/***/ },

/***/ "./far.ts"
/*!****************!*\
  !*** ./far.ts ***!
  \****************/
(__unused_webpack_module, exports, __webpack_require__) {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.far = void 0;
const mid_1 = __webpack_require__(/*! ./mid */ "./mid.ts");
exports.far = mid_1.dep;


/***/ },

/***/ "./mid.ts"
/*!****************!*\
  !*** ./mid.ts ***!
  \****************/
(__unused_webpack_module, exports, __webpack_require__) {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.dep = void 0;
var dep_1 = __webpack_require__(/*! ./dep */ "./dep.ts");
Object.defineProperty(exports, "dep", ({ enumerable: true, get: function () { return dep_1.dep; } }));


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
// This entry needs to be wrapped in an IIFE because it needs to be isolated against other modules in the chunk.
(() => {
/*!*****************!*\
  !*** ./main.js ***!
  \*****************/
__webpack_require__(/*! ./a */ "./a.ts");
__webpack_require__(/*! ./app */ "./app.ts");

})();

/******/ })()
;