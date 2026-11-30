const pkg = require('./package.json');

describe('project scripts', () => {
  test('standard npm scripts are present', () => {
    expect(pkg.scripts.check).toBe('node Scripts/check.js');
    expect(pkg.scripts.lint).toBe('eslint . && echo [LINT PASS] No problems found');
    expect(pkg.scripts.test).toBe('jest');
  });
});