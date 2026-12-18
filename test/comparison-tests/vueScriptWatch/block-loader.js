// Stands in for vue-loader's handling of the script block of a single-file
// component: what is between the script markers is handed on.
module.exports = function (source) {
    return source.split('// script\n')[1].split('// end\n')[0];
};
