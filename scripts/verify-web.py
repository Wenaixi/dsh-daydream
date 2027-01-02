"""Windows 下仅用验过摘要的 CI 归档、独立 RC2 和空白浏览器资料。"""
import argparse
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess as sp
import tarfile
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


def verify(page, profile, output, baseline):
    paths, frames, errors = [], [], []
    page.on('pageerror', lambda error: errors.append(type(error).__name__))
    page.on('websocket', lambda ws: ws.on('framesent', lambda data: frames.append(len(data))))

    def button(label):
        return page.get_by_role('button', name=label, exact=True).first

    def plugins():
        button('插件').click()
        page.get_by_text('dsh-daydream', exact=True).first.click()
        return page.locator('.dd-settings')

    button('继续').click()
    page.get_by_role('dialog', name='开始使用').get_by_role('button', name='关闭').click()
    editor = page.get_by_role('textbox', name=re.compile('描述你'))
    editor.click()
    frames.clear()
    page.on('request', lambda r: paths.append(urlsplit(r.url).path) if '/api/' in r.url else None)
    page.keyboard.type('/dd', delay=100)
    page.wait_for_load_state('networkidle')
    assert not page.get_by_role('option', name=re.compile(r'^dd\s')).count()
    page.keyboard.press('Escape')
    page.keyboard.press('Control+a')
    page.keyboard.press('Backspace')
    assert not frames
    form = plugins()
    mode = form.locator('[name=mode]')
    mode.locator('option[value=standard]').wait_for(state='attached')
    if baseline:
        form.screenshot(path=output / 'before.png')
        assert not errors, errors
        return
    assert not form.get_by_text(re.compile('检查器')).count()
    form.locator('.dd-runtime').get_by_text('Niubash 1.5.10').wait_for()
    form.locator('.dd-runtime').get_by_text('dd-search').wait_for()
    assert form.locator('[name=shell]').input_value() == 'niubash'
    assert not form.locator('.dd-save').count()
    form.screenshot(path=output / 'settings.png')
    button('刷新状态').click()
    form.locator('.dd-runtime').get_by_text('Niubash 1.5.10').wait_for()
    assert paths.count('/api/daydream/status') >= 2
    assert not any(path.startswith('/api/daydream/') and path != '/api/daydream/status' for path in paths)
    form.get_by_text('终端与回看', exact=True).click()
    wait = form.locator('[name=waitMs]')
    wait.fill('600001')
    mode.select_option('standard')
    assert form.get_by_text('本模式全部继承').is_visible()
    button('保存更改').click()
    form.locator('[name=waitMs][aria-invalid=true]:focus').wait_for()
    assert mode.input_value() == ''
    assert not any(path.endswith('/settings/mutate') for path in paths)
    button('放弃草稿').click()
    form.locator('summary').filter(has_text='搜索与读取').press('Enter')
    form.locator('[name=detail]').select_option('brief')
    form.locator('[name=read]').select_option('off')
    button('保存更改').click()
    form.get_by_text(re.compile('已保存并核对')).first.wait_for()
    assert 'brief' in (profile / 'cordis.patch.yml').read_text('utf8')
    page.get_by_role('treeitem', name='新会话').first.click()
    form.wait_for(state='hidden')
    assert plugins().locator('[name=detail]').input_value() == 'brief'
    form.get_by_text(re.compile('已关闭')).first.wait_for()
    assert not page.locator('.dd-inspector').count()
    assert not any(path.startswith('/api/daydream/') and path != '/api/daydream/status' for path in paths)
    assert not errors, errors


def run(root, archive, output, baseline):
    cli = Path(os.environ['DSH_INSTALL_DIR']).resolve()
    node = Path(shutil.which('node')).resolve()
    version = json.loads((cli / 'package.json').read_text('utf8'))['version']
    assert version == '0.4.0-rc.2', version
    home, work, dsh, tmp = [root / name for name in ('user', 'workspace', 'dsh', 'tmp')]
    for path in (home, work, dsh, tmp):
        path.mkdir()
    keys = ('SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
            'PROGRAMW6432', 'SYSTEMDRIVE', 'USERNAME', 'COMPUTERNAME', 'OS', 'PROCESSOR_ARCHITECTURE',
            'USERDOMAIN', 'PUBLIC', 'PROGRAMDATA', 'ALLUSERSPROFILE')
    env = {k: os.environ[k] for k in keys if k in os.environ}
    chrome = Path(env['PROGRAMFILES']) / 'Google/Chrome/Application/chrome.exe'
    env.update(HOME=str(home), USERPROFILE=str(home), DSH_HOME=str(dsh), TEMP=str(tmp), TMP=str(tmp),
               APPDATA=str(home / 'AppData/Roaming'), LOCALAPPDATA=str(home / 'AppData/Local'),
               PATH=f"{node.parent};{env['SYSTEMROOT']}\\System32;{env['SYSTEMROOT']}",
               HOMEDRIVE=home.drive, HOMEPATH=str(home)[2:], NPM_CONFIG_CACHE=str(tmp / 'npm'), NPM_CONFIG_OFFLINE='true')
    for key in ('APPDATA', 'LOCALAPPDATA'):
        os.makedirs(env[key])
    os.environ.clear()
    os.environ.update(env)
    profile = dsh / 'profiles/ddqa'
    nm = profile / 'node_modules'
    nm.mkdir(parents=True)
    # 对宿主官方包只读解析，插件必须从自己的归档重新解包。
    link = nm / '@deepseek-ai'
    sp.run(['cmd', '/d', '/c', 'mklink', '/J', str(link), str(cli.parent)], cwd=work, stdout=sp.DEVNULL, check=True)
    assert link.resolve() == cli.parent
    with tarfile.open(archive) as tar:
        package = json.load(tar.extractfile('package/package.json'))
        assert package['name'] == 'dsh-daydream' and package['os'] == ['win32']
        assert package['cpu'] == [sp.check_output([node, '-p', 'process.arch'], text=True).strip()]
        assert all(item.isfile() and item.name.startswith('package/') for item in tar)
        tar.extractall(nm, filter='data')
    assert (nm / 'package').resolve() == nm / 'package'
    (nm / 'package').rename(nm / 'dsh-daydream')
    deps = {'@deepseek-ai/dsh-base': version, '@deepseek-ai/dsh-web-app': version, 'dsh-daydream': package['version']}
    (profile / 'package.json').write_text(json.dumps(dict(name='dsh-profile-ddqa', private=True, dependencies=deps,
                                                         dsh={'profile': {'bundles': list(deps)}})), 'utf8')
    (profile / 'cordis.yml').write_text('[]\n', 'utf8')
    (profile / 'cordis.patch.yml').write_text(json.dumps([dict(id='workspace-controller', config=dict(documentsDirectory=str(work)))]), 'utf8')
    args = [node, cli / 'lib/bin.js', '--profile', 'ddqa']
    dump = sp.run(args + ['--dump-config'], cwd=work, capture_output=True, timeout=40, check=True)
    assert b'dsh-daydream' in dump.stdout and b'documentsDirectory' in dump.stdout and not dump.stderr
    ready, urls = threading.Event(), []
    server = sp.Popen(args + ['--host', '127.0.0.1', '--port', '0', '--no-open'], cwd=work, stdout=sp.PIPE, stderr=sp.STDOUT)

    def collect():
        for line in server.stdout:
            match = re.search(r'http://127\.0\.0\.1:(\d+)/\?[^\s\x1b]+', line.decode('utf8', 'replace'))
            if match:
                urls.append(match)
                ready.set()
        ready.set()

    reader = threading.Thread(target=collect, daemon=True)
    reader.start()
    try:
        assert ready.wait(45) and urls
        port = int(urls[0][1])
        assert port > 1024 and port != 3080
        with sync_playwright() as pw:
            browser = pw.chromium.launch_persistent_context(str(root / 'browser'), executable_path=str(chrome),
                headless=True, env=env, args=['--disable-background-networking'], locale='zh-CN', service_workers='block',
                viewport={'width': 1440, 'height': 1200})
            try:
                page = browser.new_page()
                page.set_default_timeout(15000)
                page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(f'http://127.0.0.1:{port}/') else r.abort())
                page.goto(urls[0][0], timeout=40000)
                page.wait_for_load_state('networkidle', timeout=20000)
                try:
                    verify(page, profile, output, baseline)
                except Exception:
                    page.screenshot(path=output / 'failure.png')
                    raise
            finally:
                browser.close()
    finally:
        if server.poll() is None:
            sp.run(['taskkill', '/PID', str(server.pid), '/T', '/F'], stdout=sp.DEVNULL, check=True)
        server.wait(10)
        reader.join(5)
        if urls:
            with socket.socket() as sock:
                sock.settimeout(2)
                assert sock.connect_ex(('127.0.0.1', int(urls[0][1]))) != 0
    print('DSH', version, '基线截图完成' if baseline else '设置保存与回读通过', '独立实例已退出')


if __name__ == '__main__':
    if not __debug__ or os.name != 'nt':
        raise SystemExit('需要 Windows 与启用断言的 Python')
    parser = argparse.ArgumentParser()
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--baseline', action='store_true')
    args = parser.parse_args()
    archive = args.archive.resolve(strict=True)
    with archive.open('rb') as f:
        assert hashlib.file_digest(f, 'sha256').hexdigest() == args.sha256.lower(), 'CI 归档摘要不匹配'
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='ddqa-') as temp:
        run(Path(temp).resolve(), archive, output, args.baseline)
