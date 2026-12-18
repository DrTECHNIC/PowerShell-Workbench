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

test('Предпросмотр команды скрыт до завершения выполнения', () => {
  const preview = findNode(app, n => ts.isJsxElement(n) && n.openingElement.attributes.properties.some(a => ts.isJsxAttribute(a) && a.name.getText(app) === 'className' && a.initializer?.getText(app) === '"command-line"'));
  assert.ok(preview, 'Не найдена строка предпросмотра');
  let guard = preview.parent;
  if (ts.isParenthesizedExpression(guard)) guard = guard.parent;
  assert.ok(ts.isBinaryExpression(guard), 'Предпросмотр должен зависеть от состояния выполнения');
  const render = ts.transpileModule('const render = (isRunning, displayCommand, promptSuffix) => (' + guard.getText(app) + ');', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    fileName: 'preview.tsx',
  }).outputText;
  const React = { createElement: (tag, props, ...children) => ({ tag, props, children }) };
  const run = vm.runInNewContext(render + '\nrender;', { React });
  assert.equal(run(true, 'next.ps1', 'Workbench'), false);
  assert.equal(run(true, '', 'Workbench'), false);
  const idle = run(false, 'next.ps1', 'Workbench');
  assert.equal(idle.props.className, 'command-line');
  assert.ok(JSON.stringify(idle).includes('next.ps1'));
  assert.equal(run(false, '', 'Workbench').props.className, 'command-line');
});

test('Иконка окна необязательна и определяется по месту запуска', () => {
  const start = main.indexOf('function createWindow() {');
  const end = main.indexOf('\n  });', start);
  assert.ok(start >= 0 && end > start);
  const create = main.slice(start, end + '\n  });'.length) + '\n}';
  for (const isPackaged of [false, true]) {
    for (const exists of [false, true]) {
      let options;
      const context = {
        app: { isPackaged }, path, __dirname: path.join(root, 'electron'),
        process: { resourcesPath: path.join(root, 'resources') },
        fs: { existsSync: () => exists }, mainWindow: null,
        BrowserWindow: function (value) { options = value; },
      };
      vm.runInNewContext(create + '\ncreateWindow();', context);
      if (!exists) assert.equal(options.icon, undefined);
      else assert.equal(options.icon, path.join(root, ...(isPackaged ? ['resources', 'build', 'icon.ico'] : ['build', 'icon.ico'])));
    }
  }
});

const { parseWithRegexFallback } = require('../electron/psParser.cjs');

test('CompareFiles: два входных файла и сохранение результата', () => {
  const parsed = parseWithRegexFallback([
    '# PSWorkbench:Target=File',
    'param(',
    '  [string]$Path,',
    "  [Alias('OldFile')][string]$OldPath,",
    '  [string]$OutputPath',
    ')',
  ].join('\n'));
  assert.deepEqual(parsed.flags.map(f => [f.name, f.type, f.pathKind, f.isPrimaryPath]), [
    ['-Path', 'path', 'file', true],
    ['-OldPath', 'path', 'file', false],
    ['-OutputPath', 'path', 'saveFile', false],
  ]);
});

test('Дополнительные пути не меняют тип основного пути и остальных параметров', () => {
  const parsed = parseWithRegexFallback([
    '# PSWorkbench:Target=Directory',
    'param(',
    '  [string]$ReferencePath,',
    '  [string]$Path,',
    '  [string]$InputPath,',
    '  [string]$LogPath,',
    "  [Alias('FilePath')][string]$Baseline,",
    '  [System.IO.FileInfo]$Sample,',
    '  [IO.DirectoryInfo]$Destination,',
    '  [string]$XPath,',
    '  [switch]$ShowPath,',
    "  [ValidateSet('x','y')][string]$ModePath",
    ')',
  ].join('\n'));
  assert.deepEqual(parsed.flags.map(f => f.pathKind ?? f.type), [
    'file', 'directory', 'file', 'saveFile', 'file', 'file', 'directory', 'text', 'toggle', 'select',
  ]);
  assert.deepEqual(parsed.flags.filter(f => f.isPrimaryPath).map(f => f.name), ['-Path']);
});

test('Путь из буфера обмена передаётся в PowerShell без лишних кавычек', () => {
  const js = ts.transpileModule(functionSource('normalizePathText'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const normalize = vm.runInNewContext(js + '\nnormalizePathText;');
  const file = "C:\\Мои файлы\\O'Neil $HOME.txt";
  assert.equal(normalize('"' + file + '"\r\n'), file);
  assert.equal(normalize("'C:\\Мои файлы\\O''Neil $HOME.txt'"), file);
  assert.equal(normalize('\\\\server\\share\\Old File.txt'), '\\\\server\\share\\Old File.txt');
  assert.equal(normalize('"old.txt"\r\n"new.txt"'), '');
  const source = script([flag('OldPath', 'path')]);
  const result = build(source, { test: { OldPath: normalize('"' + file + '"') } }, '');
  assert.equal(result.text, "& 'C:\\work\\a''b.ps1' -OldPath 'C:\\Мои файлы\\O''Neil $HOME.txt'");
});

test('Выбор иконки: 40 разных изображений по пять в ряд', () => {
  const declarations = ['SCRIPT_ICON_COLUMNS', 'SCRIPT_ICON_OPTIONS', 'ICON_PATHS'].map(name => {
    const node = findNode(app, n => ts.isVariableDeclaration(n) && n.name.getText(app) === name);
    return 'const ' + node.getText(app) + ';';
  });
  const js = ts.transpileModule([
    ...declarations, functionSource('getScriptIconName'), functionSource('Icon'),
    '({ columns: SCRIPT_ICON_COLUMNS, options: SCRIPT_ICON_OPTIONS, getScriptIconName, Icon });',
  ].join('\n'), {
    fileName: 'icons.tsx',
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const { columns, options, getScriptIconName, Icon } = vm.runInNewContext(js, { React: require('react') });
  const { renderToStaticMarkup } = require('react-dom/server');
  assert.equal(columns, 5);
  assert.equal(options.length, 40);
  assert.ok(options.some(opt => opt.label.includes('Abc')));
  assert.ok(options.some(opt => opt.label.includes('123')));
  const images = options.map(({ id }) => {
    assert.equal(getScriptIconName({ icon: id, file: 'example.ps1' }), id);
    const svg = renderToStaticMarkup(Icon({ name: id }));
    assert.match(svg, /<(path|circle|rect|ellipse) /, id);
    return svg;
  });
  assert.equal(new Set(images).size, options.length);
});

test('У каждого уведомления свой таймер на 10 секунд, при закрытии таймер снимается', () => {
  const duration = findNode(app, n => ts.isVariableDeclaration(n) && n.name.getText(app) === 'NOTICE_DURATION_MS');
  const js = ts.transpileModule('const ' + duration.getText(app) + ';\n' + functionSource('WorkbenchNotice'), {
    fileName: 'notice.tsx',
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const timers = new Map();
  const cleanups = [];
  const dismissed = [];
  const render = vm.runInNewContext(js + '\nWorkbenchNotice;', {
    React: require('react'),
    Icon: () => null,
    colorLabels: { success: 'Успех', warning: 'Предупреждение', danger: 'Ошибка' },
    useEffect: effect => cleanups.push(effect()),
    window: {
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
    },
  });
  for (const [id, kind] of ['success', 'warning', 'danger'].entries()) {
    render({ notice: { id, kind, message: 'Тест' }, dismiss: key => dismissed.push(key) });
  }
  assert.deepEqual([...timers.values()], [10000, 10000, 10000]);
  cleanups[1]();
  for (const callback of timers.keys()) callback();
  assert.deepEqual(dismissed, [0, 2]);
  cleanups[0]();
  cleanups[2]();
  assert.equal(timers.size, 0);
});

test('При редактировании сценария сохраняются группа и видимость', async () => {
  const js = ts.transpileModule(functionSource('handleSaveScript'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let scripts = [{ id: 'existing', groupId: 'group-1', group: 'Файлы', hidden: true, flags: [] }];
  const context = {
    api: null, isParsing: false, editingScriptId: 'existing',
    formPath: 'C:\\Tools\\CompareFiles.ps1', formTitle: 'Сравнение', formDescription: '', formIcon: 'compare',
    setIsParsing() {}, setValues() {}, resetScriptForm() {},
    setAppScripts(update) { scripts = update(scripts); },
  };
  const save = vm.runInNewContext(js + '\nhandleSaveScript;', context);
  await save();
  assert.equal(scripts[0].title, 'Сравнение');
  assert.equal(scripts[0].groupId, 'group-1');
  assert.equal(scripts[0].group, 'Файлы');
  assert.equal(scripts[0].hidden, true);
  context.editingScriptId = null;
  await save();
  assert.equal(scripts[1].groupId, undefined);
  assert.equal(scripts[1].group, '');
  assert.equal(scripts[1].hidden, false);
});

test('ValidateSet не подставляет первый пункт вместо значения по умолчанию', () => {
  const { flags } = parseWithRegexFallback([
    'param(',
    "  [ValidateSet('A','B')][string]$Mode = 'B',",
    "  [ValidateSet('Text','Csv')][string]$Format",
    ')',
  ].join('\n'));
  assert.deepEqual(flags.map(f => f.type), ['select', 'select']);
  assert.deepEqual(flags.map(f => f.defaultValue), ['B', '']);
  assert.deepEqual(flags[1].options, ['Text', 'Csv']);
});

test('ValidateSet передаётся только при явном выборе и удаляется при сбросе', () => {
  const js = ts.transpileModule(functionSource('buildInitialValuesForFlags'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const initial = vm.runInNewContext(js + '\nbuildInitialValuesForFlags;', { Object });
  const source = script([
    flag('Mode', 'select', { options: ['A', 'B'], defaultValue: 'B' }),
    flag('Format', 'select', { options: ['Text', '0'] }),
    flag('Verbose', 'toggle'),
  ]);
  source.sourcePath = 'C:\\Test.ps1';
  const values = initial(source.flags);
  const commandText = () => build(source, { test: values }, '').text;
  assert.equal(commandText(), source.sourcePath);
  values.Mode = 'B';
  values.Format = '0';
  values.Verbose = true;
  assert.equal(commandText(), source.sourcePath + " -Mode 'B' -Format '0' -Verbose");
  values.Mode = '';
  assert.equal(commandText(), source.sourcePath + " -Format '0' -Verbose");
  values.Format = '';
  assert.equal(commandText(), source.sourcePath + ' -Verbose');
  Object.assign(values, initial(source.flags));
  assert.equal(commandText(), source.sourcePath);
});
