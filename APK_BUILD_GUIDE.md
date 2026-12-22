# Cómo generar e instalar la APK de Aguspintura

La app ya está preparada con **Capacitor** y un **servicio nativo de Android** (`ObraLocationService`) que detecta continuamente si el pintor está en una obra o si ya salió, incluso con la pantalla bloqueada o la app cerrada.

## Opción A — Sin instalar programas (GitHub Actions)
1. Subí este proyecto a un repositorio en tu cuenta de GitHub.
2. En GitHub, entrá a la pestaña **Actions**.
3. Elegí **Compilar APK Aguspintura** y tocá **Run workflow** (o se compila solo cada vez que hacés push a `main`).
4. Cuando termine, bajá el archivo **`aguspintura-fichaje-apk`** y extraé **`app-debug.apk`**.
5. Pasá el archivo `.apk` al celular de cada pintor y aceptá **Instalar apps desconocidas**.

## Opción B — Desde una computadora (Android Studio)
1. Instalá Node.js 20+ y Android Studio.
2. En la carpeta del proyecto ejecutá:
   ```bash
   npm install
   npm run android:prepare
   npx cap open android
   ```
3. En Android Studio tocá **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

## Configuración en el celular de cada pintor
1. Abrí **Aguspintura** e ingresá con **Nombre + PIN**.
2. Tocá **Activar rastreo 24/7** y aceptá:
   - Ubicación precisa → **Permitir todo el tiempo**.
   - Notificaciones → **Permitir** (muestra una notificación discreta mientras controla la obra).
   - Batería → **Sin restricciones** (evita que Android cierre el rastreo).
3. Elegí si querés:
   - **Salida automática al salir de la obra** (activada por defecto).
   - **Ingreso automático al llegar a una obra** (opcional).

> Nota: El panel de administrador con Google sigue funcionando desde el navegador (`fichajeaguspintura.netlify.app`). La APK está pensada para el fichaje continuo de los pintores con Nombre + PIN.
