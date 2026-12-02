const os = require('os');
const fs = require('fs');
const path = require('path');
const spawn = require('child_process').spawn;
const getProgram = require('./getProgram');
const { getSkipReason } = require('../testConfig');

// Build
const program = getProgram.getProgram(path.resolve(__dirname, 'tsconfig.json'));
const diagnostics = getProgram.getPreEmitDiagnostics(program);
if (diagnostics.length) {
  for (const d of diagnostics) {
    process.stderr.write(getProgram.formatDiagnostic(program, d));
  }
  throw new Error('Errors in the tests');
}

// Parse command line arguments
const saveOutputMode = process.argv.indexOf('--save-output') !== -1;

const indexOfSingleTest = process.argv.indexOf('--single-test');
const singleTestToRun =
  indexOfSingleTest !== -1 && process.argv[indexOfSingleTest + 1];

const indexOfStartAtTestName = process.argv.indexOf('--start-at');
const startAtTestName =
  indexOfStartAtTestName !== -1 && process.argv[indexOfStartAtTestName + 1];

const indexOfTestCriteria = process.argv.indexOf('--match-test');
const testCriteria =
  indexOfTestCriteria !== -1 &&
  new RegExp(process.argv[indexOfTestCriteria + 1]);

const debug = process.argv.indexOf('--debug') !== -1;

// How many tests run at once. A test mostly waits on its file watcher, so
// more than one per core is fine. A debugged test runs alone.
const indexOfConcurrency = process.argv.indexOf('--concurrency');
const concurrency = debug
  ? 1
  : indexOfConcurrency !== -1
    ? parseConcurrency(process.argv[indexOfConcurrency + 1])
    : os.availableParallelism();

// A test that fails is run again, alone, this many times at most
const MAX_ATTEMPTS = 3;

/** @type {string[]} */
let passingTests = [];
/** @type {string[]} */
let failingTests = [];
/** Tests that passed, but not the first time. @type {string[]} */
const retriedTests = [];
/** Tests failed because their test.json is invalid. @type {string[]} */
const invalidTests = [];

// set up new empty staging area
const stagingPath = path.resolve(__dirname, '../../.test');
removeStagingPath(stagingPath);

runTests().catch(err => {
  console.error(err);
  process.exit(1);
});

/** @param {string | undefined} value */
function parseConcurrency(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error('--concurrency must be a whole number of 1 or more');
  }
  return parsed;
}

function removeStagingPath(folderPath) {
  fs.rmSync(folderPath, { recursive: true, force: true, maxRetries: 5 });
}

// --------------------------------------------------------------

async function runTests() {
  const start = new Date().getTime();
  console.log(
    '\n-------------------------------------------------------------------------\n'
  );
  console.log(
    `Starting to run test suites on ${os.platform()}, ${concurrency} at a time...\n`
  );

  const testDir = __dirname;

  if (singleTestToRun) {
    const testName = getTestNameFromPath(singleTestToRun);
    if (isRunnableTest(testName)) {
      const [passed] = await runTestsInPool([testName], 1);
      if (passed) {
        passingTests.push(singleTestToRun);
      } else {
        failingTests.push(singleTestToRun);
      }
    }
  } else {
    // loop through each test directory triggering a test run as child process

    /** @type {string[]} */
    const availableTests = fs
      .readdirSync(testDir)
      // First, so skip messages are only logged for the selected tests
      .filter(
        /**
         * @param {string} testName
         */ testName => (testCriteria ? !!testName.match(testCriteria) : true)
      )
      .filter(
        /**
         * @param {string} testName
         */ testName => {
          if (startAtTestName && testName < startAtTestName) {
            return false;
          }

          return isRunnableTest(testName);
        }
      );

    // Allow more than one attempt to pass, as watch tests are occasionally
    // flaky. Retries run one at a time, in case running together was the cause.
    let attempt = 0;
    while (++attempt <= MAX_ATTEMPTS && passingTests.length < availableTests.length) {
      if (attempt > 1) {
        console.log(`Some tests failed; re-running (attempt ${attempt})`);
      }

      const testsToRun = availableTests.filter(
        testName => !passingTests.includes(testName)
      );
      const results = await runTestsInPool(
        testsToRun,
        attempt === 1 ? concurrency : 1
      );
      testsToRun.forEach((testName, index) => {
        if (results[index]) {
          passingTests.push(testName);
          if (attempt > 1) {
            retriedTests.push(testName);
          }
        }
      });
    }

    failingTests = availableTests.filter(
      testName => !passingTests.includes(testName)
    );
  }

  failingTests = failingTests.concat(invalidTests);

  const end = new Date().getTime();
  console.log(
    '\n-------------------------------------------------------------------------\n'
  );
  const totalTests = passingTests.length + failingTests.length;
  console.log(
    `${totalTests} test suites took ${(end - start) / 1000} seconds to run.\n`
  );
  if (passingTests.length > 0) {
    console.log(
      `${passingTests.length} test suite(s) passed.\n\n - ${passingTests.join(
        '\n - '
      )}\n`
    );
  }

  if (retriedTests.length > 0) {
    console.log(
      `${retriedTests.length} of those only passed when run again; they may be flaky.\n\n - ${retriedTests.join(
        '\n - '
      )}\n`
    );
  }

  // TEMPORARY
  const ruleDir = path.resolve(__dirname, '../../.rule-counts');
  const totals = {};
  for (const f of fs.existsSync(ruleDir) ? fs.readdirSync(ruleDir) : []) {
    const counts = JSON.parse(fs.readFileSync(path.join(ruleDir, f), 'utf8'));
    for (const k in counts) totals[k] = (totals[k] || 0) + counts[k];
  }
  for (const k of Object.keys(totals).sort()) console.log('RULE ' + String(totals[k]).padStart(6) + ' ' + k);

  if (failingTests.length > 0) {
    console.log(
      `${failingTests.length} test suite(s) failed.\n\n - ${failingTests.join(
        '\n - '
      )}\n`
    );
    process.exit(1);
  } else {
    console.log('No tests failed; congratulations!');
  }
}

/**
 * Whether a folder is a test to run, applying the rules in its `test.json`
 * (see test/testConfig.js) and logging why a test is skipped. An invalid
 * test.json fails that test. A name that doesn't exist counts as runnable,
 * so the run reports it as failing.
 * @param {string} testName
 */
function isRunnableTest(testName) {
  const testPath = path.join(__dirname, testName);
  if (!fs.existsSync(testPath)) {
    return true;
  }
  // testLib is the library the npmLink test links to, not a test
  if (!fs.statSync(testPath).isDirectory() || testName === 'testLib') {
    return false;
  }
  let skipReason;
  try {
    skipReason = getSkipReason(testPath, require('webpack').version);
  } catch (err) {
    console.log(`Failing test ${testName} as its test.json is invalid: ${err instanceof Error ? err.message : err}`);
    invalidTests.push(testName);
    return false;
  }
  if (skipReason) {
    console.log(`Skipping test ${testName}: ${skipReason}`);
    return false;
  }
  return true;
}

/** @param {string} testNameOrPath */
function getTestNameFromPath(testNameOrPath) {
  var tsLoaderPath = path.resolve(__dirname, '../..');
  var tsLoaderBasename = path.basename(tsLoaderPath);
  var comparisonTestsRelativeRoot = path.relative(tsLoaderPath, __dirname);
  var comparisonTestsAbsoluteRoot = path.join(
    tsLoaderPath,
    comparisonTestsRelativeRoot
  );
  // It wasn’t a path in comparison-tests; assume it was a test name
  if (
    testNameOrPath.indexOf(
      path.join(tsLoaderBasename, comparisonTestsRelativeRoot)
    ) === -1
  ) {
    return testNameOrPath;
  }
  // E.g. projectReferences/lib/index.ts
  var testPathRelativeToComparisonTests = path.relative(
    comparisonTestsAbsoluteRoot,
    testNameOrPath
  );
  return testPathRelativeToComparisonTests.split(path.sep)[0];
}

/**
 * Run tests, each isolated in a child process, several at a time
 *
 * @param {string[]} testNames
 * @param {number} limit how many run at once
 * @returns {Promise<boolean[]>} whether each test passed, in the order given
 */
async function runTestsInPool(testNames, limit) {
  /** @type {boolean[]} */
  const results = [];
  let next = 0;
  async function worker() {
    while (next < testNames.length) {
      const index = next++;
      results[index] = await runTestAsChildProcess(testNames[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, testNames.length) }, worker)
  );
  return results;
}

/**
 * Run test isolated in a child process. Its output is held back until it
 * ends, so tests running together don't interleave, and is only shown in full
 * if it failed, or passed only because it is marked as flaky.
 *
 * @param {string} testName
 * @returns {Promise<boolean>} whether it passed
 */
function runTestAsChildProcess(testName) {
  const nodeArgs = debug ? ['--inspect-brk=5858'] : [];
  const jasminePath = path.resolve(__dirname, '../../node_modules/jasmine/bin/jasmine.js');
  const jasmineArgs = [
    // keeps the transpileOnly run after the normal one
    '--random=false',
    // also tells picocolors to colour webpack's output, which the snapshots expect
    '--color',
    // Relative, as Jasmine treats spec paths as globs: a checkout path with `[` or `{` wouldn't match
    path.relative(process.cwd(), path.join(__dirname, 'create-and-execute-test.js')),
    // the rest are create-and-execute-test.js's own arguments
    '--',
    '--test-to-run=' + testName,
  ].concat(saveOutputMode ? ['--save-output'] : []);

  return new Promise(resolve => {
    const start = Date.now();
    const child = spawn(process.execPath, nodeArgs.concat(jasminePath, jasmineArgs), {
      // A debugged test writes straight to the terminal, as the debugger pauses it
      stdio: debug ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    if (child.stdout && child.stderr) {
      child.stdout.on('data', data => (output += data));
      child.stderr.on('data', data => (output += data));
    }
    let finished = false;
    /** @param {boolean} passed */
    function finish(passed) {
      if (finished) {
        return;
      }
      finished = true;
      const seconds = ((Date.now() - start) / 1000).toFixed(1);
      console.log(`${passed ? 'passed' : 'FAILED'}  ${testName} (${seconds}s)`);
      // A test marked _FLAKY_ passes when its output differs, and says so
      if ((!passed || output.includes('Flaky test error!')) && output) {
        console.log(`\n${output}\n`);
      }
      resolve(passed);
    }
    child.on('error', err => {
      output += String(err);
      finish(false);
    });
    child.on('close', code => finish(code === 0));
  });
}
