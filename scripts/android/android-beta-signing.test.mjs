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

test("Beta signing uses environment variables and overrides only the debug signing config", () => {
  const configured = configureGradle(capacitorGradleTemplate);
  assert.ok(configured.includes("storeFile file(System.getenv('WARISAT_ANDROID_BETA_KEYSTORE_PATH'))"));
  assert.ok(configured.includes("storePassword System.getenv('WARISAT_ANDROID_BETA_STORE_PASSWORD')"));
  assert.ok(configured.includes("keyAlias System.getenv('WARISAT_ANDROID_BETA_KEY_ALIAS')"));
  assert.ok(configured.includes("keyPassword System.getenv('WARISAT_ANDROID_BETA_KEY_PASSWORD')"));
  assert.ok(configured.includes("debug {\n            signingConfig signingConfigs.warisatBeta"));
  assert.ok(configured.includes("release {\n            minifyEnabled false"));
  assert.ok(configured.includes("// WARISAT_BETA_STABLE_DEBUG_SIGNING_V1"));
});

test("Beta signing patch is idempotent", () => {
  const once = configureGradle(capacitorGradleTemplate);
  assert.equal(configureGradle(once), once);
});

test("Beta signing patch fails safely when the generated Capacitor Gradle template changes", () => {
  assert.throws(
    () => configureGradle("android {\n    buildTypes {\n        debug { }\n        release { }\n    }\n}"),
    /Structure Gradle inattendue/
  );
  assert.throws(
    () => configureGradle("android { }"),
    /Bloc buildTypes introuvable ou ambigu/
  );
});
