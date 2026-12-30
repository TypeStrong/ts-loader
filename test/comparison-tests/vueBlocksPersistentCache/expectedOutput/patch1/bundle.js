/******/ (() => { // webpackBootstrap
/******/ 	var __webpack_modules__ = ({

/***/ "./app.ts":
/*!****************!*\
  !*** ./app.ts ***!
  \****************/
/***/ ((__unused_webpack_module, exports) => {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.name = void 0;
exports.name = 'app again';


/***/ }),

/***/ "./other.js":
/*!******************!*\
  !*** ./other.js ***!
  \******************/
/***/ ((module) => {

module.exports = 3;


/***/ }),

/***/ "./plain.vue":
/*!*******************!*\
  !*** ./plain.vue ***!
  \*******************/
/***/ ((__unused_webpack_module, __webpack_exports__, __webpack_require__) => {

"use strict";
__webpack_require__.r(__webpack_exports__);
/* harmony export */ __webpack_require__.d(__webpack_exports__, {
/* harmony export */   "default": () => (__WEBPACK_DEFAULT_EXPORT__)
/* harmony export */ });
/* harmony import */ var _plain_vue_vue_type_script_lang_ts__WEBPACK_IMPORTED_MODULE_0__ = __webpack_require__(/*! ./plain.vue?vue&type=script&lang=ts */ "./plain.vue?vue&type=script&lang=ts");
/* harmony import */ var _plain_vue_vue_type_template_ts_true__WEBPACK_IMPORTED_MODULE_1__ = __webpack_require__(/*! ./plain.vue?vue&type=template&ts=true */ "./plain.vue?vue&type=template&ts=true");


/* harmony default export */ const __WEBPACK_DEFAULT_EXPORT__ = ({ ..._plain_vue_vue_type_script_lang_ts__WEBPACK_IMPORTED_MODULE_0__["default"], render: _plain_vue_vue_type_template_ts_true__WEBPACK_IMPORTED_MODULE_1__.render });


/***/ }),

/***/ "./plain.vue?vue&type=script&lang=ts":
/*!*******************************************!*\
  !*** ./plain.vue?vue&type=script&lang=ts ***!
  \*******************************************/
/***/ ((__unused_webpack_module, exports) => {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
const count = 'plain script';
exports["default"] = { name: 'plain', count };


/***/ }),

/***/ "./plain.vue?vue&type=template&ts=true":
/*!*********************************************!*\
  !*** ./plain.vue?vue&type=template&ts=true ***!
  \*********************************************/
/***/ ((__unused_webpack_module, exports) => {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.render = render;
const shown = 'plain template';
function render() {
    return shown;
}


/***/ }),

/***/ "./suffixed.vue":
/*!**********************!*\
  !*** ./suffixed.vue ***!
  \**********************/
/***/ ((__unused_webpack_module, __webpack_exports__, __webpack_require__) => {

"use strict";
__webpack_require__.r(__webpack_exports__);
/* harmony export */ __webpack_require__.d(__webpack_exports__, {
/* harmony export */   "default": () => (__WEBPACK_DEFAULT_EXPORT__)
/* harmony export */ });
/* harmony import */ var _suffixed_vue_vue_type_script_lang_ts__WEBPACK_IMPORTED_MODULE_0__ = __webpack_require__(/*! ./suffixed.vue?vue&type=script&lang=ts */ "./suffixed.vue?vue&type=script&lang=ts");
/* harmony import */ var _suffixed_vue_vue_type_template_ts_true__WEBPACK_IMPORTED_MODULE_1__ = __webpack_require__(/*! ./suffixed.vue?vue&type=template&ts=true */ "./suffixed.vue?vue&type=template&ts=true");


/* harmony default export */ const __WEBPACK_DEFAULT_EXPORT__ = ({ ..._suffixed_vue_vue_type_script_lang_ts__WEBPACK_IMPORTED_MODULE_0__["default"], render: _suffixed_vue_vue_type_template_ts_true__WEBPACK_IMPORTED_MODULE_1__.render });


/***/ }),

/***/ "./suffixed.vue?vue&type=script&lang=ts":
/*!**********************************************!*\
  !*** ./suffixed.vue?vue&type=script&lang=ts ***!
  \**********************************************/
/***/ ((__unused_webpack_module, exports) => {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
const count = 'suffixed script';
exports["default"] = { name: 'suffixed', count };


/***/ }),

/***/ "./suffixed.vue?vue&type=template&ts=true":
/*!************************************************!*\
  !*** ./suffixed.vue?vue&type=template&ts=true ***!
  \************************************************/
/***/ ((__unused_webpack_module, exports) => {

"use strict";

Object.defineProperty(exports, "__esModule", ({ value: true }));
exports.render = render;
const shown = 'suffixed template';
function render() {
    return shown;
}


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
/******/ 	/* webpack/runtime/define property getters */
/******/ 	(() => {
/******/ 		// define getter functions for harmony exports
/******/ 		__webpack_require__.d = (exports, definition) => {
/******/ 			for(var key in definition) {
/******/ 				if(__webpack_require__.o(definition, key) && !__webpack_require__.o(exports, key)) {
/******/ 					Object.defineProperty(exports, key, { enumerable: true, get: definition[key] });
/******/ 				}
/******/ 			}
/******/ 		};
/******/ 	})();
/******/ 	
/******/ 	/* webpack/runtime/hasOwnProperty shorthand */
/******/ 	(() => {
/******/ 		__webpack_require__.o = (obj, prop) => (Object.prototype.hasOwnProperty.call(obj, prop))
/******/ 	})();
/******/ 	
/******/ 	/* webpack/runtime/make namespace object */
/******/ 	(() => {
/******/ 		// define __esModule on exports
/******/ 		__webpack_require__.r = (exports) => {
/******/ 			if(typeof Symbol !== 'undefined' && Symbol.toStringTag) {
/******/ 				Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
/******/ 			}
/******/ 			Object.defineProperty(exports, '__esModule', { value: true });
/******/ 		};
/******/ 	})();
/******/ 	
/************************************************************************/
/******/ 	
/******/ 	// startup
/******/ 	// Load entry module and return exports
/******/ 	__webpack_require__("./suffixed.vue");
/******/ 	__webpack_require__("./plain.vue");
/******/ 	__webpack_require__("./app.ts");
/******/ 	// This entry module is referenced by other modules so it can't be inlined
/******/ 	var __webpack_exports__ = __webpack_require__("./other.js");
/******/ 	
/******/ })()
;