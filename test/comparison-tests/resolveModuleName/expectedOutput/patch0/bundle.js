/******/ (() => { // webpackBootstrap
/******/ 	var __webpack_modules__ = ({

/***/ "./app.ts"
/*!****************!*\
  !*** ./app.ts ***!
  \****************/
(__unused_webpack_module, exports, __webpack_require__) {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.wrong = exports.def = void 0;
const baz_1 = __webpack_require__(/*! baz */ "./baz-pkg/index.js");
const greeting_1 = __webpack_require__(/*! ./greeting */ "./greeting.ts");
exports.def = (0, baz_1.makeHello)(1, 2);
// Deliberate type error: only reported this way if 'baz' and 'foo' resolved
// through the custom resolver - otherwise it's a TS2307 "Cannot find module".
exports.wrong = exports.def.hello;
console.log(greeting_1.greeting, exports.def, exports.wrong);


/***/ },

/***/ "./greeting.ts"
/*!*********************!*\
  !*** ./greeting.ts ***!
  \*********************/
(__unused_webpack_module, exports) {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.greeting = void 0;
exports.greeting = 'hello';


/***/ },

/***/ "./baz-pkg/index.js"
/*!**************************!*\
  !*** ./baz-pkg/index.js ***!
  \**************************/
(__unused_webpack_module, exports) {

exports.makeHello = function (hello, world) {
  return { hello: hello, world: world };
};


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
/******/ 	
/******/ 	// startup
/******/ 	// Load entry module and return exports
/******/ 	// This entry module is referenced by other modules so it can't be inlined
/******/ 	let __webpack_exports__ = __webpack_require__("./app.ts");
/******/ 	
/******/ })()
;