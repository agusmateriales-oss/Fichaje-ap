import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const androidDir = path.join(rootDir, 'android');
const nativeSrcDir = path.join(rootDir, 'android-native', 'app', 'src', 'main', 'java');
const targetSrcDir = path.join(androidDir, 'app', 'src', 'main', 'java');
const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');

if (!fs.existsSync(androidDir)) {
  console.log('Generando proyecto Android con Capacitor...');
  execSync('npx cap add android', { stdio: 'inherit' });
}

if (fs.existsSync(nativeSrcDir)) {
  fs.cpSync(nativeSrcDir, targetSrcDir, { recursive: true, force: true });
  console.log('Archivos nativos de rastreo copiados a android/app/src/main/java.');
}

if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  const requiredPermissions = [
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
    '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
    '<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />',
    '<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />',
    '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    '<uses-permission android:name="android.permission.WAKE_LOCK" />',
    '<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />',
    '<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />',
  ];

  const missingPermissions = requiredPermissions.filter((perm) => !manifest.includes(perm));
  if (missingPermissions.length > 0) {
    manifest = manifest.replace(
      '</manifest>',
      `\n    <!-- Permisos de ubicación en segundo plano para Aguspintura -->\n    ${missingPermissions.join('\n    ')}\n</manifest>`
    );
  }

  const serviceBlock = `
        <service
            android:name=".ObraLocationService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="location" />

        <receiver
            android:name=".BootReceiver"
            android:enabled="true"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.QUICKBOOT_POWERON" />
            </intent-filter>
        </receiver>
    `;

  if (!manifest.includes('android:name=".ObraLocationService"')) {
    manifest = manifest.replace('</application>', `${serviceBlock}\n    </application>`);
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('AndroidManifest.xml actualizado con permisos y servicio en segundo plano.');
}

// Copy brand icons into Android launcher icons if available
const launcherIconSrc = path.join(rootDir, 'public', 'pwa-512x512.png');
if (fs.existsSync(launcherIconSrc)) {
  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
  for (const density of ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi']) {
    const dir = path.join(resDir, density);
    if (fs.existsSync(dir)) {
      fs.copyFileSync(launcherIconSrc, path.join(dir, 'ic_launcher.png'));
      fs.copyFileSync(launcherIconSrc, path.join(dir, 'ic_launcher_round.png'));
      fs.copyFileSync(launcherIconSrc, path.join(dir, 'ic_launcher_foreground.png'));
    }
  }
}

execSync('npx cap sync android', { stdio: 'inherit' });
console.log('Proyecto Android listo en ./android');
