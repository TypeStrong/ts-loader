/* eslint-disable no-var, strict, prefer-arrow-callback */
"use strict";

var path = require("path");

module.exports = {
  mode: 'development',

  module: {
    rules: [
      {
        test: /\.ts$/,
        loader: "ts-loader"
      }
    ]
  },

  resolve: {
    extensions: [".ts", ".js"]
  }
};

// for test harness purposes only, you would not need this in a normal project
module.exports.resolveLoader = {
  alias: { "ts-loader": path.join(__dirname, "../../../index.js") }
};
