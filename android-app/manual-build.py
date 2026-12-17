#!/usr/bin/env python3
"""Proper manual APK build (Gradle daemon cannot run in this sandbox:
other_tcp permission blocks Java localhost sockets).
Resolves Maven deps via POMs, aapt2 compile+link all resources,
merges library manifests, javac + d8, zipalign + apksigner."""
import os, re, shutil, subprocess, sys, urllib.request, zipfile
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.abspath(__file__))
SDK = os.path.expanduser('~/workspace/tools/android-sdk')
BT = os.path.join(SDK, 'build-tools/35.0.0')
ANDROID_JAR = os.path.join(SDK, 'platforms/android-35/android.jar')
JAVA_HOME = os.path.expanduser('~/workspace/tools/jdk21')
WORK = os.path.join(ROOT, 'manual-build')
DEPS = os.path.join(WORK, 'deps')
VERSION_CODE = 4
VERSION_NAME = '1.3'

ROOT_DEPS = [
    ('androidx.appcompat', 'appcompat', '1.7.0'),
    ('androidx.coordinatorlayout', 'coordinatorlayout', '1.2.0'),
    ('androidx.core', 'core-splashscreen', '1.0.1'),
    ('androidx.core', 'core', '1.15.0'),
    ('androidx.activity', 'activity', '1.9.2'),
    ('androidx.fragment', 'fragment', '1.8.4'),
    ('androidx.webkit', 'webkit', '1.12.1'),
    ('org.apache.cordova', 'framework', '10.1.1'),
    ('org.jetbrains.kotlin', 'kotlin-stdlib', '1.9.25'),
]
REPOS = ['https://dl.google.com/android/repository/addons_list-5.xml']  # placeholder
MAVEN = ['https://dl.google.com/dl/android/maven2', 'https://repo.maven.apache.org/maven2']
NS = {'m': 'http://maven.apache.org/POM/4.0.0'}

def fetch(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return True
    for base in MAVEN:
        try:
            req = urllib.request.Request(base + '/' + url, headers={'User-Agent': 'manual-build'})
            with urllib.request.urlopen(req, timeout=60) as r, open(dest + '.tmp', 'wb') as f:
                shutil.copyfileobj(r, f)
            os.rename(dest + '.tmp', dest)
            return True
        except Exception:
            pass
    return False

def pom_deps(g, a, v):
    path = f"{g.replace('.', '/')}/{a}/{v}/{a}-{v}.pom"
    dest = os.path.join(DEPS, f"{a}-{v}.pom")
    if not fetch(path, dest):
        print('POM FAIL', g, a, v); return [], 'jar'
    try:
        tree = ET.parse(dest)
    except Exception as e:
        print('POM parse fail', a, e); return [], 'jar'
    root = tree.getroot()
    props = {}
    pel = root.find('m:properties', NS)
    if pel is not None:
        for c in pel:
            props[c.tag.split('}')[1]] = c.text or ''
    parent = root.find('m:parent', NS)
    packaging = root.findtext('m:packaging', 'jar', NS)
    # dependencyManagement versions
    dm = {}
    for d in root.findall('.//m:dependencyManagement/m:dependencies/m:dependency', NS):
        dm[(d.findtext('m:groupId', '', NS), d.findtext('m:artifactId', '', NS))] = d.findtext('m:version', '', NS)
    deps = []
    for d in root.findall('m:dependencies/m:dependency', NS):
        dg = d.findtext('m:groupId', '', NS); da = d.findtext('m:artifactId', '', NS)
        dv = d.findtext('m:version', '', NS) or dm.get((dg, da), '')
        scope = d.findtext('m:scope', 'compile', NS)
        typ = d.findtext('m:type', 'jar', NS)
        optional = d.findtext('m:optional', 'false', NS) == 'true'
        if scope in ('test', 'provided', 'system') or optional:
            continue
        dv = re.sub(r'\$\{([^}]+)\}', lambda m: props.get(m.group(1), m.group(0)), dv)
        if not dv or '$' in dv:
            # try parent pom properties via known androidx pattern: skip, log
            print('  skip unresolved', dg, da, dv); continue
        # version ranges / dynamic
        dv = dv.strip('[]()').split(',')[0]
        deps.append((dg, da, dv, typ))
    return deps, packaging

def resolve():
    os.makedirs(DEPS, exist_ok=True)
    seen = {}
    queue = [(g, a, v, None) for g, a, v in ROOT_DEPS]
    artifacts = []
    while queue:
        g, a, v, typ = queue.pop(0)
        key = (g, a)
        if key in seen:
            continue
        seen[key] = v
        deps, packaging = pom_deps(g, a, v)
        ext = 'aar' if (typ == 'aar' or packaging == 'aar') else 'jar'
        fname = f"{a}-{v}.{ext}"
        dest = os.path.join(DEPS, fname)
        url = f"{g.replace('.', '/')}/{a}/{v}/{fname}"
        if not fetch(url, dest):
            # try other ext
            ext2 = 'jar' if ext == 'aar' else 'aar'
            fname2 = f"{a}-{v}.{ext2}"
            if fetch(f"{g.replace('.', '/')}/{a}/{v}/{fname2}", os.path.join(DEPS, fname2)):
                ext, fname, dest = ext2, fname2, os.path.join(DEPS, fname2)
            else:
                print('ARTIFACT FAIL', g, a, v); continue
        artifacts.append((g, a, v, ext, dest))
        print('dep', g, a, v, ext)
        for dg, da, dv, dt in deps:
            if (dg, da) not in seen:
                queue.append((dg, da, dv, dt))
    return artifacts

def run(cmd, **kw):
    print('+', ' '.join(cmd[:6]), '...' if len(cmd) > 6 else '')
    env=dict(os.environ); env['JAVA_HOME']=JAVA_HOME; env['PATH']=os.path.join(JAVA_HOME,'bin')+':'+env.get('PATH','')
    r = subprocess.run(cmd, capture_output=True, text=True, env=env, **kw)
    if r.returncode != 0:
        print(r.stdout[-3000:]); print(r.stderr[-3000:])
        raise SystemExit(f'FAILED: {cmd[0]} rc={r.returncode}')
    return r

def main():
    artifacts = resolve()
    aars = [x for x in artifacts if x[3] == 'aar']
    jars = [x[4] for x in artifacts if x[3] == 'jar' and x[1] not in ('kotlin-stdlib-jdk7','kotlin-stdlib-jdk8','kotlin-stdlib-common')]
    # extract AARs
    lib_dirs = []
    for g, a, v, ext, dest in aars:
        d = os.path.join(WORK, 'aar', a)
        if not os.path.exists(os.path.join(d, 'classes.jar')):
            os.makedirs(d, exist_ok=True)
            with zipfile.ZipFile(dest) as z:
                z.extractall(d)
        lib_dirs.append((g, a, d))
    # --- merged manifest ---
    AND = '{http://schemas.android.com/apk/res/android}'
    ET.register_namespace('android', 'http://schemas.android.com/apk/res/android')
    app_manifest = os.path.join(ROOT, 'android/app/src/main/AndroidManifest.xml')
    tree = ET.parse(app_manifest); mroot = tree.getroot()
    mroot.set(f'{AND}versionCode', str(VERSION_CODE))
    mroot.set(f'{AND}versionName', VERSION_NAME)
    app_el = mroot.find('application')
    existing = {(el.tag, el.get(f'{AND}name')) for el in app_el}
    perms = {el.get(f'{AND}name') for el in mroot.findall('uses-permission')}
    cap_manifests = [('capacitor', 'node_modules/@capacitor/android/capacitor/src/main/AndroidManifest.xml'),
        ('app', 'node_modules/@capacitor/app/android/src/main/AndroidManifest.xml'),
        ('local-notifications', 'node_modules/@capacitor/local-notifications/android/src/main/AndroidManifest.xml'),
        ('share', 'node_modules/@capacitor/share/android/src/main/AndroidManifest.xml'),
        ('status-bar', 'node_modules/@capacitor/status-bar/android/src/main/AndroidManifest.xml')]
    lib_dirs = lib_dirs + [(None, name, os.path.join(ROOT, os.path.dirname(rel))) for name, rel in cap_manifests]
    for g, a, d in lib_dirs:
        mf = os.path.join(d, 'AndroidManifest.xml')
        if not os.path.exists(mf):
            continue
        try:
            lroot = ET.parse(mf).getroot()
        except Exception as e:
            print('lib manifest parse fail', a, e); continue
        for p in lroot.findall('uses-permission'):
            name = p.get(f'{AND}name')
            if name and name not in perms:
                perms.add(name); mroot.append(p)
        lapp = lroot.find('application')
        if lapp is None:
            continue
        for el in lapp:
            key = (el.tag, el.get(f'{AND}name'))
            if key in existing:
                continue
            # replace ${applicationId} placeholders
            for node in el.iter():
                for k, val in list(node.attrib.items()):
                    if '${applicationId}' in val:
                        node.set(k, val.replace('${applicationId}', 'com.qidao.ourhome'))
            existing.add(key); app_el.append(el)
            print('merged component', a, el.tag, el.get(f'{AND}name'))
    # FGS type: dataSync (API29+) instead of specialUse+property (API31/34)
    for svc in app_el.findall('service'):
        if svc.get(f'{AND}name') == '.KeepAliveService':
            svc.set(f'{AND}foregroundServiceType', 'dataSync')
            for prop in svc.findall('property'):
                svc.remove(prop)
    for p in list(mroot.findall('uses-permission')):
        if p.get(f'{AND}name') == 'android.permission.FOREGROUND_SERVICE_SPECIAL_USE':
            p.set(f'{AND}name', 'android.permission.FOREGROUND_SERVICE_DATA_SYNC')
    for node in mroot.iter():
        for k, val in list(node.attrib.items()):
            if '${applicationId}' in val:
                node.set(k, val.replace('${applicationId}', 'com.qidao.ourhome'))
    if any('DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION' in (el.get(f'{AND}name') or '') for el in mroot.findall('uses-permission')):
        perm = ET.SubElement(mroot, 'permission')
        perm.set(f'{AND}name', 'com.qidao.ourhome.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION')
        perm.set(f'{AND}protectionLevel', 'signature')
    merged = os.path.join(WORK, 'AndroidManifest.xml')
    tree.write(merged, encoding='utf-8', xml_declaration=True)
    # --- resources ---
    res_dirs = [os.path.join(ROOT, 'android/app/src/main/res')]
    packages = []
    for g, a, d in lib_dirs:
        if os.path.exists(os.path.join(d, 'classes.jar')) and os.path.isdir(os.path.join(d, 'res')):
            res_dirs.append(os.path.join(d, 'res'))
        # R package from AAR manifest package attr
        mf = os.path.join(d, 'AndroidManifest.xml')
        if os.path.exists(os.path.join(d, 'classes.jar')) and os.path.exists(mf):
            try:
                pkg = ET.parse(mf).getroot().get('package')
                if pkg: packages.append(pkg)
            except Exception:
                pass
    # capacitor library + plugin res & packages
    cap_libs = [
        ('com.getcapacitor.android', 'node_modules/@capacitor/android/capacitor'),
        ('com.capacitorjs.plugins.app', 'node_modules/@capacitor/app/android'),
        ('com.capacitorjs.plugins.localnotifications', 'node_modules/@capacitor/local-notifications/android'),
        ('com.capacitorjs.plugins.share', 'node_modules/@capacitor/share/android'),
        ('com.capacitorjs.plugins.statusbar', 'node_modules/@capacitor/status-bar/android'),
    ]
    for pkg, rel in cap_libs:
        packages.append(pkg)
        rd = os.path.join(ROOT, rel, 'src/main/res')
        if os.path.isdir(rd):
            res_dirs.append(rd)
    compiled = os.path.join(WORK, 'compiled')
    shutil.rmtree(compiled, ignore_errors=True); os.makedirs(compiled)
    flats = []
    for i, rd in enumerate(res_dirs):
        out = os.path.join(compiled, str(i)); os.makedirs(out)
        run([os.path.join(BT, 'aapt2'), 'compile', '--dir', rd, '-o', out])
        flats += [os.path.join(out, f) for f in os.listdir(out)]
    gen = os.path.join(WORK, 'gen'); shutil.rmtree(gen, ignore_errors=True); os.makedirs(gen)
    unsigned = os.path.join(WORK, 'unsigned.apk')
    link_cmd = [os.path.join(BT, 'aapt2'), 'link', '-o', unsigned,
                '-I', ANDROID_JAR, '--manifest', merged,
                '--min-sdk-version', '23', '--target-sdk-version', '35',
                '--version-code', str(VERSION_CODE), '--version-name', VERSION_NAME,
                '--java', gen, '--extra-packages', ':'.join(sorted(set(packages))),
                '--auto-add-overlay', '-A', os.path.join(ROOT, 'android/app/src/main/assets'),
                '-A', os.path.join(ROOT, 'node_modules/@capacitor/android/capacitor/src/main/assets')]
    # library assets (capacitor native-bridge.js lives in capacitor res? check assets)
    run(link_cmd + flats)
    print('aapt2 link ok')
    # --- javac ---
    sources = []
    for base in [os.path.join(ROOT, 'android/app/src/main/java')] + \
                [os.path.join(ROOT, rel, 'src/main/java') for _, rel in cap_libs] + [gen]:
        for dp, _, fns in os.walk(base):
            sources += [os.path.join(dp, f) for f in fns if f.endswith('.java')]
    cp = [ANDROID_JAR] + jars + [os.path.join(d, 'classes.jar') for _, _, d in lib_dirs if os.path.exists(os.path.join(d, 'classes.jar'))]
    classes = os.path.join(WORK, 'classes'); shutil.rmtree(classes, ignore_errors=True); os.makedirs(classes)
    run([os.path.join(JAVA_HOME, 'bin/javac'), '-source', '17', '-target', '17',
         '-cp', ':'.join(cp), '-d', classes] + sources)
    print('javac ok', len(sources), 'sources')
    # --- d8 ---
    dexout = os.path.join(WORK, 'dex'); shutil.rmtree(dexout, ignore_errors=True); os.makedirs(dexout)
    app_jar = os.path.join(WORK, 'app-classes.jar')
    with zipfile.ZipFile(app_jar, 'w') as z:
        for dp, _, fns in os.walk(classes):
            for f in fns:
                full = os.path.join(dp, f)
                z.write(full, os.path.relpath(full, classes))
    d8_inputs = [app_jar] + jars + [os.path.join(d, 'classes.jar') for _, _, d in lib_dirs if os.path.exists(os.path.join(d, 'classes.jar'))]
    # AAR libs/*.jar
    for _, _, d in lib_dirs:
        ld = os.path.join(d, 'libs')
        if os.path.isdir(ld):
            d8_inputs += [os.path.join(ld, f) for f in os.listdir(ld) if f.endswith('.jar')]
    run([os.path.join(BT, 'd8'), '--release', '--min-api', '23', '--lib', ANDROID_JAR,
         '--output', dexout] + d8_inputs)
    print('d8 ok', os.listdir(dexout))
    # --- package ---
    with zipfile.ZipFile(unsigned, 'a', zipfile.ZIP_DEFLATED) as z:
        for f in sorted(os.listdir(dexout)):
            if f.endswith('.dex'):
                z.write(os.path.join(dexout, f), f)
        # native libs from AARs if any
        for _, a, d in lib_dirs:
            jni = os.path.join(d, 'jni')
            if os.path.isdir(jni):
                for dp, _, fns in os.walk(jni):
                    for f in fns:
                        full = os.path.join(dp, f)
                        z.write(full, 'lib/' + os.path.relpath(full, jni))
    aligned = os.path.join(WORK, 'aligned.apk')
    run([os.path.join(BT, 'zipalign'), '-f', '-p', '4', unsigned, aligned])
    pw = open(os.path.join(ROOT, 'keystore-password.txt')).read().strip()
    signed = os.path.join(WORK, 'signed.apk')
    run([os.path.join(BT, 'apksigner'), 'sign', '--ks', os.path.join(ROOT, 'our-home.keystore'),
         '--ks-pass', 'pass:' + pw, '--key-pass', 'pass:' + pw, '--ks-key-alias', 'ourhome',
         '--out', signed, aligned])
    run([os.path.join(BT, 'apksigner'), 'verify', '--verbose', signed])
    dest = os.path.expanduser('~/workspace/your_files/our-home.apk')
    shutil.copy(signed, dest)
    print('APK ->', dest, os.path.getsize(dest))

if __name__ == '__main__':
    main()
