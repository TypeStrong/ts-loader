module.exports = function (contents) {
  return contents.replace("b: string = 'one'", 'b: number = 1');
};
