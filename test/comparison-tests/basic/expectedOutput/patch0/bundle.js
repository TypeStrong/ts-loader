/******/ (() => { // webpackBootstrap
/******/ 	var __webpack_modules__ = ({

/***/ "./submodule/submodule.ts"
/*!********************************!*\
  !*** ./submodule/submodule.ts ***!
  \********************************/
(module, __unused_webpack_exports, __webpack_require__) {

"use strict";

const externalLib = __webpack_require__(/*! externalLib */ "./lib/externalLib.js");
externalLib.doSomething("");
var message = "Hello from submodule";
module.exports = message;


/***/ },

/***/ "./lib/externalLib.js"
/*!****************************!*\
  !*** ./lib/externalLib.js ***!
  \****************************/
(module) {

module.exports = {
    doSomething: function() { }   
}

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
// This entry needs to be wrapped in an IIFE because it needs to be in strict mode.
(() => {
"use strict";
let exports = __webpack_exports__;
/*!****************!*\
  !*** ./app.ts ***!
  \****************/

Object.defineProperty(exports, "__esModule", ({ value: true }));
const submodule = __webpack_require__(/*! ./submodule/submodule */ "./submodule/submodule.ts");
const externalLib = __webpack_require__(/*! externalLib */ "./lib/externalLib.js");
externalLib.doSomething2(submodule);

})();

/******/ })()
;