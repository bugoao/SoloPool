// One TypeScript transform/cache for backend and HTTP regressions. The check
// runner typechecks source AND tests once before this transpile-only pass.
module.exports = {
  rootDir: __dirname,
  roots: ['<rootDir>/src', '<rootDir>/test'],
  testMatch: ['<rootDir>/src/**/*.spec.ts', '<rootDir>/test/**/*.e2e-spec.ts'],
  moduleFileExtensions: ['js', 'json', 'ts'],
  testEnvironment: 'node',
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: { isolatedModules: true }, diagnostics: false }],
    'path-to-regexp[/\\\\].+\\.js$': ['ts-jest', {
      tsconfig: { allowJs: true, isolatedModules: true }, diagnostics: false,
    }],
  },
  transformIgnorePatterns: ['node_modules/(?!.*path-to-regexp/)'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.spec.ts'],
  coverageDirectory: 'coverage',
};
