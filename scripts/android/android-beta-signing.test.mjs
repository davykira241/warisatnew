import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { configureGradle } = require("../configure-android-beta-signing.cjs");

const capacitorGradleTemplate = `apply plugin: 'com.android.application'

android {
    namespace = "com.getcapacitor.myapp"
    defaultConfig {
        applicationId "com.warisat.android"
    }
    buildTypes {
        release {
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }
    }
}
`;

test("WariSat debug signing uses the supplied keystore filename and reads local or CI credentials", () => {
  const configured = configureGradle(capacitorGradleTemplate);
  assert.ok(configured.includes('storeFile = file("warisat-debug.keystore")'));
  assert.ok(configured.includes("System.getenv('WARISAT_ANDROID_BETA_STORE_PASSWORD') ?: warisatBetaSigningProperties.getProperty('storePassword')"));
  assert.ok(configured.includes("System.getenv('WARISAT_ANDROID_BETA_KEY_ALIAS') ?: warisatBetaSigningProperties.getProperty('keyAlias')"));
  assert.ok(configured.includes("System.getenv('WARISAT_ANDROID_BETA_KEY_PASSWORD') ?: warisatBetaSigningProperties.getProperty('keyPassword')"));
  assert.ok(configured.includes("debug {\n            signingConfig signingConfigs.warisatBeta"));
  assert.ok(configured.includes("release {\n            minifyEnabled false"));
  assert.ok(configured.includes('rootProject.file("warisat-beta-signing.properties")'));
  assert.ok(configured.includes("// WARISAT_BETA_STABLE_DEBUG_SIGNING_V1"));
});

test("WariSat debug signing patch is idempotent", () => {
  const once = configureGradle(capacitorGradleTemplate);
  assert.equal(configureGradle(once), once);
});

test("WariSat debug signing patch fails safely when the generated Capacitor Gradle template changes", () => {
  assert.throws(
    () => configureGradle("android {\n    buildTypes {\n        debug { }\n        release { }\n    }\n}"),
    /Structure Gradle inattendue/
  );
  assert.throws(
    () => configureGradle("android { }"),
    /Bloc buildTypes introuvable ou ambigu/
  );
});
