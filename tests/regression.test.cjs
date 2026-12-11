const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = ts.createSourceFile('App.tsx', read('src/App.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const main = read('electron/main.cjs');

function findNode(node, predicate) {
  if (predicate(node)) return node;
  return ts.forEachChild(node, child => findNode(child, predicate));
}

function functionSource(name) {
  const node = findNode(app, n => ts.isFunctionDeclaration(n) && n.name?.text === name);
  assert.ok(node, 'Не найдена функция ' + name);
  return node.getText(app);
}

const command = findNode(app, n => ts.isVariableDeclaration(n) && n.name.getText(app) === 'commandState');
assert.ok(command && ts.isCallExpression(command.initializer));
const callback = command.initializer.arguments[0];
const code = ts.transpileModule([
  functionSource('quotePsString'),
  functionSource('isCompatibleWithSet'),
  'const build = (active, values, activeParameterSet) => (' + callback.getText(app) + ')();',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const build = vm.runInNewContext(code + '\nbuild;');

function script(flags) {
  return { id: 'test', sourcePath: "C:\\work\\a'b.ps1", flags };
}
function flag(name, type, extra = {}) {
  return { id: name, name: '-' + name, type, ...extra };
}

test('Строки, пути, кавычки и знаки доллара передаются буквально', () => {
  const source = script([flag('Path', 'path'), flag('Text', 'text')]);
  const result = build(source, { test: { Path: 'C:\\folder $HOME\\file', Text: "a'b $HOME ` ; & x”" } }, '');
  assert.equal(result.error, '');
  assert.equal(result.text, "& 'C:\\work\\a''b.ps1' -Path 'C:\\folder $HOME\\file' -Text 'a''b $HOME ` ; & x”'");
});

test('Логический параметр: отсутствие, true и false различаются', () => {
  const source = script([flag('Enabled', 'toggle', { isBoolParam: true })]);
  assert.equal(build(source, { test: { Enabled: '' } }, '').text, "& 'C:\\work\\a''b.ps1'");
  assert.match(build(source, { test: { Enabled: 'true' } }, '').text, /-Enabled:\$true$/);
  assert.match(build(source, { test: { Enabled: 'false' } }, '').text, /-Enabled:\$false$/);
  source.flags[0].mandatory = true;
  assert.notEqual(build(source, { test: { Enabled: '' } }, '').error, '');
});

test('Switch не превращается в bool, несовместимый набор исключён', () => {
  const source = script([flag('Recurse', 'toggle'), flag('Other', 'text', { parameterSets: ['Other'] })]);
  assert.match(build(source, { test: { Recurse: true, Other: 'x' } }, 'Default').text, /-Recurse$/);
  assert.equal(build(source, { test: { Recurse: false } }, '').text, "& 'C:\\work\\a''b.ps1'");
});

test('Некорректные числа, управляющие символы и имена отклоняются', () => {
  const source = script([flag('Count', 'number')]);
  assert.equal(build(source, { test: { Count: '-1.5e2' } }, '').error, '');
  for (const Count of ['1; Write-Output x', 'NaN', '1e999']) assert.notEqual(build(source, { test: { Count } }, '').error, '');
  assert.notEqual(build(script([flag('Text', 'text')]), { test: { Text: 'a\nb' } }, '').error, '');
  assert.notEqual(build(script([flag('Bad;Name', 'text')]), {}, '').error, '');
});

test('Регулярные выражения AST-парсера доходят до PowerShell без потерь', () => {
  const source = read('electron/psParser.cjs');
  const start = source.indexOf('const psCode = `');
  const end = source.indexOf('`;', start);
  assert.ok(start >= 0 && end > start);
  const psCode = vm.runInNewContext(source.slice(start, end + 2) + '\npsCode;');
  assert.ok(psCode.includes(String.raw`-PathType\s+Leaf\b`));
  assert.ok(psCode.includes(String.raw`-PathType\s+Container\b`));
  assert.ok(!psCode.includes('\b'));
  assert.ok(psCode.indexOf('if ($errors.Count -gt 0)') < psCode.indexOf('$rawContent ='));
});

test('Устаревший процесс не сбрасывает новую сессию', async () => {
  const start = main.indexOf('function getShellWorkingDirectory()');
  const end = main.indexOf('function completeFileSystemPath(', start);
  assert.ok(start >= 0 && end > start);
  const events = [];
  const children = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter(); child.stderr.setEncoding = () => {};
    child.stdin = new EventEmitter(); child.stdin.write = () => true;
    child.pid = children.length + 100; child.exitCode = null;
    child.kill = () => { child.exitCode = 0; };
    children.push(child);
    return child;
  };
  const context = vm.createContext({ fs, spawn, randomUUID, process: { platform: 'linux' }, setTimeout, clearTimeout, sendTerminalEvent: e => events.push(e), stripAnsi: s => s });
  vm.runInContext('let psProcess = null, session = null, shellReady = false; let shellInfo = { shellExe: "test", cwd: ".", projectRoot: "." };\n' + main.slice(start, end), context);
  try {
    const first = vm.runInContext('startPowerShellSession()', context);
    const second = vm.runInContext('startPowerShellSession()', context);
    first.child.emit('close', 0);
    assert.equal(vm.runInContext('session', context), second);
    second.child.stdout.emit('data', second.init + '|C:\\work\n');
    assert.equal(await vm.runInContext('waitForShell()', context), second);
    second.pending = 'test-command-marker';
    second.child.stdout.emit('data', 'test-command-marker|0|C:\\work\n');
    assert.equal(second.pending, null);
    assert.equal(events.at(-1).type, 'done');
    second.child.emit('close', 1);
    assert.equal(vm.runInContext('session', context), null);
    assert.equal(events.at(-1).type, 'error');
  } finally { vm.runInContext('stopPowerShellProcessOnly()', context); }
});

test('Конфигурация проверяется до записи', () => {
  const start = main.indexOf('function isConfigValid(');
  const end = main.indexOf('function allowedSender(', start);
  assert.ok(start >= 0 && end > start);
  const validate = vm.runInNewContext(main.slice(start, end) + '\nisConfigValid;');
  assert.equal(validate({ schemaVersion: 4, scripts: [], colors: { accent: '#123456' }, promptMode: 'name' }), true);
  assert.equal(validate({ schemaVersion: 999 }), false);
  assert.equal(validate({ scripts: [null] }), false);
  assert.equal(validate({ colors: { accent: 'invalid' } }), false);
});


test('Путь с пробелами заключён в кавычки; обычный путь запускается без оператора вызова', () => {
  const source = script([]);
  source.sourcePath = 'C:\\Additional\\Projects\\PS Workbench\\scripts\\hello.ps1';
  const executable = build(source, {}, '').text;
  assert.equal(executable, "& 'C:\\Additional\\Projects\\PS Workbench\\scripts\\hello.ps1'");
  const declaration = findNode(app, n => ts.isVariableDeclaration(n) && n.name.getText(app) === 'displayCommand');
  assert.ok(declaration?.initializer);
  const display = command => vm.runInNewContext(declaration.initializer.getText(app), { command });
  assert.equal(display(executable), "'C:\\Additional\\Projects\\PS Workbench\\scripts\\hello.ps1'");
  assert.equal(display("C:\\Scripts\\hello.ps1"), "C:\\Scripts\\hello.ps1");
  assert.equal(display("& 'C:\\Scripts\\$name.ps1' -Enabled:$false"), "'C:\\Scripts\\$name.ps1' -Enabled:$false");
  source.sourcePath = 'C:\\Scripts\\hello.ps1';
  assert.equal(build(source, {}, '').text, source.sourcePath);
  source.sourcePath = 'C:\\Scripts\\$name.ps1';
  assert.equal(build(source, {}, '').text, "& 'C:\\Scripts\\$name.ps1'");
});

test('Настройка видимости строки ввода принимает только boolean', () => {
  const start = main.indexOf('function isConfigValid(');
  const end = main.indexOf('function allowedSender(', start);
  const validate = vm.runInNewContext(main.slice(start, end) + '\nisConfigValid;');
  assert.equal(validate({ showManualInput: false }), true);
  assert.equal(validate({ showManualInput: true }), true);
  assert.equal(validate({ showManualInput: 'false' }), false);
});
