use adblock::lists::{FilterSet, ParseOptions};
use adblock::request::Request;
use adblock::resources::Resource;
use adblock::Engine;
use jni::objects::{JClass, JString};
use jni::sys::{jboolean, jlong, jstring};
use jni::JNIEnv;
use serde_json::json;
use std::collections::HashSet;
use std::sync::Mutex;

struct NativeEngine {
    engine: Mutex<Engine>,
}

fn read_java_string(env: &mut JNIEnv<'_>, value: &JString<'_>) -> String {
    env.get_string(value).map(|value| value.into()).unwrap_or_default()
}

fn return_json(env: &mut JNIEnv<'_>, value: serde_json::Value) -> jstring {
    let serialized = value.to_string();
    env.new_string(serialized)
        .map(|value| value.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

unsafe fn engine_from_handle<'a>(handle: jlong) -> Option<&'a NativeEngine> {
    if handle == 0 {
        return None;
    }
    (handle as *const NativeEngine).as_ref()
}

#[no_mangle]
pub extern "system" fn Java_ee_forgr_capacitor_1inappbrowser_WarisatNativeAdblock_nativeCreateEngine(
    mut env: JNIEnv,
    _class: JClass,
    filter_lists_json: JString,
    resources_json: JString,
) -> jlong {
    let filter_lists_text = read_java_string(&mut env, &filter_lists_json);
    let filter_lists: Vec<String> = match serde_json::from_str(&filter_lists_text) {
        Ok(lists) => lists,
        Err(_) => return 0,
    };
    if filter_lists.is_empty() {
        return 0;
    }

    let resources_text = read_java_string(&mut env, &resources_json);
    let resources: Vec<Resource> = if resources_text.trim().is_empty() {
        Vec::new()
    } else {
        match serde_json::from_str(&resources_text) {
            Ok(resources) => resources,
            Err(_) => return 0,
        }
    };

    let mut filter_set = FilterSet::new(true);
    for filter_list in filter_lists {
        if !filter_list.trim().is_empty() {
            filter_set.add_filter_list(filter_list, ParseOptions::default());
        }
    }
    let mut engine = Engine::new_with_filter_set(filter_set);
    engine.use_resources(resources);

    Box::into_raw(Box::new(NativeEngine {
        engine: Mutex::new(engine),
    })) as jlong
}

#[no_mangle]
pub extern "system" fn Java_ee_forgr_capacitor_1inappbrowser_WarisatNativeAdblock_nativeCheck(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    url: JString,
    source_url: JString,
    request_type: JString,
    method: JString,
) -> jstring {
    let url = read_java_string(&mut env, &url);
    let source_url = read_java_string(&mut env, &source_url);
    let request_type = read_java_string(&mut env, &request_type);
    let method = read_java_string(&mut env, &method).to_ascii_lowercase();

    let result = unsafe { engine_from_handle(handle) }
        .and_then(|native| native.engine.lock().ok())
        .map(|engine| {
            match Request::new(&url, &source_url, &request_type, &method) {
                Ok(request) => {
                    let decision = engine.check_network_request(&request);
                    json!({
                        "shouldBlock": decision.should_block(),
                        "rewrittenUrl": decision.rewritten_url,
                        "redirect": decision.redirect,
                        "error": null
                    })
                }
                Err(error) => json!({
                    "shouldBlock": false,
                    "rewrittenUrl": null,
                    "redirect": null,
                    "error": error.to_string()
                }),
            }
        })
        .unwrap_or_else(|| json!({
            "shouldBlock": false,
            "rewrittenUrl": null,
            "redirect": null,
            "error": "Brave native engine is not initialized"
        }));

    return_json(&mut env, result)
}

#[no_mangle]
pub extern "system" fn Java_ee_forgr_capacitor_1inappbrowser_WarisatNativeAdblock_nativeShouldBlock(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    url: JString,
    source_url: JString,
    request_type: JString,
    method: JString,
) -> jboolean {
    let url = read_java_string(&mut env, &url);
    let source_url = read_java_string(&mut env, &source_url);
    let request_type = read_java_string(&mut env, &request_type);
    let method = read_java_string(&mut env, &method).to_ascii_lowercase();

    let blocked = unsafe { engine_from_handle(handle) }
        .and_then(|native| native.engine.lock().ok())
        .map(|engine| {
            Request::new(&url, &source_url, &request_type, &method)
                .map(|request| engine.check_network_request(&request).should_block())
                .unwrap_or(false)
        })
        .unwrap_or(false);

    if blocked { 1 } else { 0 }
}

#[no_mangle]
pub extern "system" fn Java_ee_forgr_capacitor_1inappbrowser_WarisatNativeAdblock_nativeCosmeticResources(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    page_url: JString,
) -> jstring {
    let page_url = read_java_string(&mut env, &page_url);

    let result = unsafe { engine_from_handle(handle) }
        .and_then(|native| native.engine.lock().ok())
        .map(|engine| {
            let resources = engine.url_cosmetic_resources(&page_url);
            json!({
                "hideSelectors": resources.hide_selectors.into_iter().collect::<Vec<_>>(),
                "proceduralActions": resources.procedural_actions.into_iter().collect::<Vec<_>>(),
                "exceptions": resources.exceptions.into_iter().collect::<Vec<_>>(),
                "injectedScript": resources.injected_script,
                "generichide": resources.generichide
            })
        })
        .unwrap_or_else(|| json!({
            "hideSelectors": [],
            "proceduralActions": [],
            "exceptions": [],
            "injectedScript": "",
            "generichide": false
        }));

    return_json(&mut env, result)
}

#[no_mangle]
pub extern "system" fn Java_ee_forgr_capacitor_1inappbrowser_WarisatNativeAdblock_nativeHiddenClassIdSelectors(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    classes_json: JString,
    ids_json: JString,
    exceptions_json: JString,
) -> jstring {
    let classes: Vec<String> = serde_json::from_str(&read_java_string(&mut env, &classes_json))
        .unwrap_or_default();
    let ids: Vec<String> =
        serde_json::from_str(&read_java_string(&mut env, &ids_json)).unwrap_or_default();
    let exceptions: HashSet<String> =
        serde_json::from_str::<Vec<String>>(&read_java_string(&mut env, &exceptions_json))
            .unwrap_or_default()
            .into_iter()
            .collect();

    let selectors = unsafe { engine_from_handle(handle) }
        .and_then(|native| native.engine.lock().ok())
        .map(|engine| engine.hidden_class_id_selectors(classes, ids, &exceptions))
        .unwrap_or_default();

    return_json(
        &mut env,
        json!(selectors.into_iter().take(3000).collect::<Vec<_>>()),
    )
}

#[no_mangle]
pub extern "system" fn Java_ee_forgr_capacitor_1inappbrowser_WarisatNativeAdblock_nativeDestroyEngine(
    _env: JNIEnv,
    _class: JClass,
    handle: jlong,
) {
    if handle != 0 {
        unsafe {
            drop(Box::from_raw(handle as *mut NativeEngine));
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_ee_forgr_capacitor_1inappbrowser_WarisatNativeAdblock_nativeLibraryAvailable(
    _env: JNIEnv,
    _class: JClass,
) -> jboolean {
    1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_engine_blocks_network_rules() {
        let engine = Engine::new_with_list_text("||ads.example.test^$script".to_string());
        let request = Request::new(
            "https://ads.example.test/banner.js",
            "https://publisher.example.test/watch",
            "script",
            "get",
        )
        .expect("valid request");
        assert!(engine.check_network_request(&request).should_block());
    }

    #[test]
    fn native_engine_returns_cosmetic_rules() {
        let engine = Engine::new_with_list_text("publisher.example.test##.warisat-ad-slot".to_string());
        let resources = engine.url_cosmetic_resources("https://publisher.example.test/watch");
        assert!(resources.hide_selectors.contains(".warisat-ad-slot"));
    }

    #[test]
    fn resource_catalog_is_deserializable() {
        let resources: Vec<Resource> = serde_json::from_str("[]").expect("empty resource catalog");
        assert!(resources.is_empty());
    }
}
