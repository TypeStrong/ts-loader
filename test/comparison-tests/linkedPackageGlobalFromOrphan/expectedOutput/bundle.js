/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ "./app.ts"
/*!****************!*\
  !*** ./app.ts ***!
  \****************/
(__unused_webpack_module, exports, __webpack_require__) {


Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.total = void 0;
const lib_1 = __webpack_require__(/*! lib */ "./lib/index.ts");
exports.total = lib_1.count;
console.log(lib_1.label, exports.total);


/***/ },

/***/ "./common/index.ts"
/*!*************************!*\
  !*** ./common/index.ts ***!
  \*************************/
(__unused_webpack_module, exports, __webpack_require__) {


Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.fromExtra = exports.label = void 0;
const mid_1 = __webpack_require__(/*! ./mid */ "./common/mid.ts");
exports.label = mid_1.mid;
exports.fromExtra = injected;


/***/ },

/***/ "./common/mid.ts"
/*!***********************!*\
  !*** ./common/mid.ts ***!
  \***********************/
(__unused_webpack_module, exports, __webpack_require__) {


Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.mid = void 0;
const util_1 = __webpack_require__(/*! ./util */ "./common/util.ts");
exports.mid = util_1.value;


/***/ },

/***/ "./common/util.ts"
/*!************************!*\
  !*** ./common/util.ts ***!
  \************************/
(__unused_webpack_module, exports) {


Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.value = void 0;
exports.value = 'count';


/***/ },

/***/ "./extra.ts"
/*!******************!*\
  !*** ./extra.ts ***!
  \******************/
(__unused_webpack_module, exports) {


Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.extra = void 0;
exports.extra = 1;


/***/ },

/***/ "./lib/index.ts"
/*!**********************!*\
  !*** ./lib/index.ts ***!
  \**********************/
(__unused_webpack_module, exports, __webpack_require__) {


Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.count = exports.label = void 0;
var common_1 = __webpack_require__(/*! common */ "./common/index.ts");
Object.defineProperty(exports, "label", ({ enumerable: true, get: function () { return common_1.label; } }));
exports.count = 2;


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
/******/ 	__webpack_require__("./app.ts");
/******/ 	let __webpack_exports__ = __webpack_require__("./extra.ts");
/******/ 	
/******/ })()
;