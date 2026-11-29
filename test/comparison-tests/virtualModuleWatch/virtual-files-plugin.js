const path = require('path');

// Gives webpack files that aren't on disk, the way a virtual-modules plugin
// does: its input file system answers for them, and its watcher, which only
// looks at the disk, reports them as removed on a rebuild.
class VirtualFilesPlugin {
    constructor(files) {
        this.files = files;
    }

    apply(compiler) {
        const files = new Map(
            Object.entries(this.files).map(([name, contents]) => [
                path.join(compiler.context, name),
                Buffer.from(contents)
            ])
        );
        const disk = compiler.inputFileSystem;
        function stats(contents) {
            return {
                isFile: () => true,
                isDirectory: () => false,
                isSymbolicLink: () => false,
                size: contents.length,
                // An unchanging time, or webpack rebuilds the module in every build.
                mtime: new Date(1),
                mtimeMs: 1,
                ctimeMs: 1,
                birthtimeMs: 1
            };
        }
        // The last argument is the callback of the async form.
        function answer(method, result) {
            return (fileName, ...args) => {
                const contents = files.get(fileName);
                if (contents === undefined) {
                    return disk[method](fileName, ...args);
                }
                const callback = args[args.length - 1];
                return typeof callback === 'function'
                    ? callback(null, result(contents))
                    : result(contents);
            };
        }
        const virtual = {
            stat: answer('stat', stats),
            lstat: answer('lstat', stats),
            statSync: answer('statSync', stats),
            readFile: answer('readFile', contents => contents),
            readFileSync: answer('readFileSync', contents => contents)
        };
        compiler.inputFileSystem = new Proxy(disk, {
            get: (target, property) =>
                virtual[property] ??
                (typeof target[property] === 'function'
                    ? target[property].bind(target)
                    : target[property])
        });

        // Left unwatched, so the watcher's report doesn't start a rebuild of
        // its own that a patch's rebuild would race with...
        const watchFileSystem = compiler.watchFileSystem;
        compiler.watchFileSystem = {
            watch: (watchedFiles, ...args) =>
                watchFileSystem.watch(
                    [...watchedFiles].filter(fileName => !files.has(fileName)),
                    ...args
                )
        };
        // ...and reported as removed on every rebuild instead.
        compiler.hooks.watchRun.tap('VirtualFilesPlugin', () => {
            for (const fileName of files.keys()) {
                compiler.removedFiles?.add(fileName);
            }
        });
    }
}

module.exports = VirtualFilesPlugin;
