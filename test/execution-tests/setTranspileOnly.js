'use strict';

/**
 * Turns on transpileOnly wherever the config uses ts-loader.
 * @param {import('webpack').Configuration} webpackConfig
 */
function setTranspileOnly(webpackConfig) {
    /** @param {any} use a rule, or an entry in a rule's `use` */
    function setOption(use) {
        if (typeof use.loader === 'string' && use.loader.includes('ts-loader')) {
            use.options = Object.assign({}, use.options, { transpileOnly: true });
        }
    }
    for (const rule of /** @type {any[]} */ (webpackConfig.module?.rules ?? [])) {
        if (Array.isArray(rule.use)) {
            rule.use.forEach(setOption);
        } else {
            setOption(rule);
        }
    }
}

module.exports = { setTranspileOnly };
