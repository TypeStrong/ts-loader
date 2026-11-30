/*
 * ATTENTION: The "eval" devtool has been used (maybe by default in mode: "development").
 * This devtool is neither made for production nor for readable output files.
 * It uses "eval()" calls to create a separate source file in the browser devtools.
 * If you are trying to read the output file, select a different devtool (https://webpack.js.org/configuration/devtool/)
 * or disable the default devtool with "devtool: false".
 * If you are looking for production-ready output files, see mode: "production" (https://webpack.js.org/configuration/mode/).
 */
/******/ (() => { // webpackBootstrap
/******/ 	var __webpack_modules__ = ({

/***/ "./a.ts":
/*!**************!*\
  !*** ./a.ts ***!
  \**************/
/***/ ((__unused_webpack_module, exports) => {

"use strict";
eval("{\nObject.defineProperty(exports, \"__esModule\", ({ value: true }));\nexports.a = void 0;\nexports.a = 2;\n\n\n//# sourceURL=webpack:///./a.ts?\n}");

/***/ }),

/***/ "./app.ts":
/*!****************!*\
  !*** ./app.ts ***!
  \****************/
/***/ ((__unused_webpack_module, exports, __webpack_require__) => {

"use strict";
eval("{\nObject.defineProperty(exports, \"__esModule\", ({ value: true }));\nexports.app = void 0;\nconst far_1 = __webpack_require__(/*! ./far */ \"./far.ts\");\nexports.app = far_1.far;\n\n\n//# sourceURL=webpack:///./app.ts?\n}");

/***/ }),

/***/ "./dep.ts":
/*!****************!*\
  !*** ./dep.ts ***!
  \****************/
/***/ ((__unused_webpack_module, exports) => {

"use strict";
eval("{\nObject.defineProperty(exports, \"__esModule\", ({ value: true }));\nexports.dep = void 0;\nexports.dep = 'one';\n\n\n//# sourceURL=webpack:///./dep.ts?\n}");

/***/ }),

/***/ "./far.ts":
/*!****************!*\
  !*** ./far.ts ***!
  \****************/
/***/ ((__unused_webpack_module, exports, __webpack_require__) => {

"use strict";
eval("{\nObject.defineProperty(exports, \"__esModule\", ({ value: true }));\nexports.far = void 0;\nconst mid_1 = __webpack_require__(/*! ./mid */ \"./mid.ts\");\nexports.far = mid_1.dep;\n\n\n//# sourceURL=webpack:///./far.ts?\n}");

/***/ }),

/***/ "./main.js":
/*!*****************!*\
  !*** ./main.js ***!
  \*****************/
/***/ ((__unused_webpack_module, __unused_webpack_exports, __webpack_require__) => {

eval("{__webpack_require__(/*! ./a */ \"./a.ts\");\n__webpack_require__(/*! ./app */ \"./app.ts\");\n\n\n//# sourceURL=webpack:///./main.js?\n}");

/***/ }),

/***/ "./mid.ts":
/*!****************!*\
  !*** ./mid.ts ***!
  \****************/
/***/ ((__unused_webpack_module, exports, __webpack_require__) => {

"use strict";
eval("{\nObject.defineProperty(exports, \"__esModule\", ({ value: true }));\nexports.dep = void 0;\nvar dep_1 = __webpack_require__(/*! ./dep */ \"./dep.ts\");\nObject.defineProperty(exports, \"dep\", ({ enumerable: true, get: function () { return dep_1.dep; } }));\n\n\n//# sourceURL=webpack:///./mid.ts?\n}");

/***/ })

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
/******/ 		__webpack_modules__[moduleId](module, module.exports, __webpack_require__);
/******/ 	
/******/ 		// Return the exports of the module
/******/ 		return module.exports;
/******/ 	}
/******/ 	
/************************************************************************/
/******/ 	
/******/ 	// startup
/******/ 	// Load entry module and return exports
/******/ 	// This entry module can't be inlined because the eval devtool is used.
/******/ 	var __webpack_exports__ = __webpack_require__("./main.js");
/******/ 	
/******/ })()
;