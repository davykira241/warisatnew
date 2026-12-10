export function buildBraveCosmeticScript(resources = {}) {
  const selectors = Array.isArray(resources.hideSelectors)
    ? resources.hideSelectors.filter(value => typeof value === "string" && value.length > 0 && value.length < 1000).slice(0, 2500)
    : [];
  const proceduralActions = Array.isArray(resources.proceduralActions)
    ? resources.proceduralActions.filter(value => typeof value === "string" && value.length > 0).slice(0, 1000)
    : [];
  const injectedScript = typeof resources.injectedScript === "string" ? resources.injectedScript : "";
  const css = selectors.map(selector => selector + "{display:none!important;visibility:hidden!important;}").join("\n");

  return `(function(){
    "use strict";
    var styleId="warisat-brave-cosmetic-filters";
    var cssText=${JSON.stringify(css)};
    try {
      var style=document.getElementById(styleId);
      if(!cssText){if(style)style.remove();}
      else {
        if(!style){style=document.createElement("style");style.id=styleId;(document.head||document.documentElement).appendChild(style);}
        style.textContent=cssText;
      }
    } catch (_) {}

    var encodedRules=${JSON.stringify(proceduralActions)};
    function parseRule(value){try{return JSON.parse(value);}catch(_){return null;}}
    function getCandidates(rule){
      var ops=Array.isArray(rule&&rule.selector)?rule.selector:[];
      var cssOp=ops.find(function(op){return op&&op.type==="css-selector"&&typeof op.arg==="string";});
      if(cssOp){try{return Array.from(document.querySelectorAll(cssOp.arg)).slice(0,5000);}catch(_){return [];}}
      var xpathOp=ops.find(function(op){return op&&op.type==="xpath"&&typeof op.arg==="string";});
      if(xpathOp){
        try {
          var snapshot=document.evaluate(xpathOp.arg,document,null,XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,null);
          var found=[];
          for(var i=0;i<Math.min(snapshot.snapshotLength,5000);i++){var node=snapshot.snapshotItem(i);if(node&&node.nodeType===1)found.push(node);}
          return found;
        } catch(_) { return []; }
      }
      return [];
    }
    function applyOperator(elements,op){
      if(!op||typeof op.arg!=="string")return elements;
      var arg=op.arg;
      try {
        if(op.type==="has-text") {
          var needle=arg.toLocaleLowerCase();
          return elements.filter(function(el){return (el.textContent||"").toLocaleLowerCase().includes(needle);});
        }
        if(op.type==="matches-attr") {
          var pair=arg.split("=");
          var name=pair.shift().trim();
          var expected=pair.join("=").replace(/^["']|["']$/g,"").trim();
          if(!name)return [];
          return elements.filter(function(el){return el.hasAttribute(name)&&(!expected||el.getAttribute(name)===expected);});
        }
        if(op.type==="matches-path") {
          var matcher=new RegExp(arg);
          return elements.filter(function(){return matcher.test(location.pathname+location.search);});
        }
        if(op.type==="min-text-length") {
          var minimum=Math.max(0,Number(arg)||0);
          return elements.filter(function(el){return (el.textContent||"").trim().length>=minimum;});
        }
        if(op.type==="matches-css" || op.type==="matches-css-before" || op.type==="matches-css-after") {
          var split=arg.indexOf(":");
          if(split<1)return [];
          var property=arg.slice(0,split).trim();
          var expected=arg.slice(split+1).trim();
          var pseudo=op.type==="matches-css-before"?"::before":op.type==="matches-css-after"?"::after":null;
          return elements.filter(function(el){return getComputedStyle(el,pseudo).getPropertyValue(property).trim()===expected;});
        }
        if(op.type==="xpath") {
          return elements.flatMap(function(el){
            try {
              var snapshot=document.evaluate(arg,el,null,XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,null);
              var found=[];
              for(var i=0;i<Math.min(snapshot.snapshotLength,1000);i++){var node=snapshot.snapshotItem(i);if(node&&node.nodeType===1)found.push(node);}
              return found;
            } catch(_) { return []; }
          }).slice(0,5000);
        }
        if(op.type==="upward") {
          var count=Number(arg);
          if(Number.isInteger(count)&&count>=1&&count<=10) {
            return elements.map(function(el){var node=el;for(var i=0;i<count&&node;i++)node=node.parentElement;return node;}).filter(Boolean);
          }
          return elements.map(function(el){try{return el.closest(arg);}catch(_){return null;}}).filter(Boolean);
        }
      } catch (_) { return []; }
      // Unsupported operators are deliberately ignored rather than interpreted unsafely.
      return elements;
    }
    function applyAction(el,action){
      if(!el||!el.isConnected)return;
      if(!action){el.style.setProperty("display","none","important");return;}
      var type=action.type,arg=typeof action.arg==="string"?action.arg:"";
      if(type==="remove"){el.remove();return;}
      if(type==="style"){el.style.cssText+=";"+arg;return;}
      if(type==="remove-attr"){if(arg&&!/[\s"'<>]/.test(arg))el.removeAttribute(arg);return;}
      if(type==="remove-class"){if(arg&&!/[\s"'<>]/.test(arg))el.classList.remove(arg);return;}
      el.style.setProperty("display","none","important");
    }
    function runProcedural(){
      for(var i=0;i<encodedRules.length;i++){
        var rule=parseRule(encodedRules[i]);
        if(!rule)continue;
        var ops=Array.isArray(rule.selector)?rule.selector:[];
        var elements=getCandidates(rule);
        for(var j=0;j<ops.length;j++){
          if(ops[j]&&ops[j].type!=="css-selector")elements=applyOperator(elements,ops[j]);
        }
        elements.slice(0,5000).forEach(function(el){applyAction(el,rule.action);});
      }
    }
    try { runProcedural(); } catch (_) {}
    try {
      if(window.__warisatBraveCosmeticObserver)window.__warisatBraveCosmeticObserver.disconnect();
      var pending=false;
      window.__warisatBraveCosmeticObserver=new MutationObserver(function(records){
        if(pending||!records.some(function(record){return record.addedNodes&&record.addedNodes.length;}))return;
        pending=true;
        requestAnimationFrame(function(){pending=false;try{runProcedural();}catch(_){}});
      });
      window.__warisatBraveCosmeticObserver.observe(document.documentElement,{childList:true,subtree:true});
    } catch (_) {}
    try { ${injectedScript} } catch (_) {}
  })();`;
}
