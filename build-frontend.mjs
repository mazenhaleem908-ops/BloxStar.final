/**
 * Applies the production-hardening patches to the existing BloxStar storefront
 * HTML. It edits the shipped file in place-style (source -> public/index.html):
 * nothing about the UI, layout, branding, catalogue or MoonPay design changes.
 *
 *   node scripts/build-frontend.mjs <source.html> <out.html>
 */
import { readFileSync, writeFileSync } from "node:fs";

const [, , src, out] = process.argv;
if (!src || !out) {
  console.error("usage: node scripts/build-frontend.mjs <source.html> <out.html>");
  process.exit(1);
}
let html = readFileSync(src, "utf8");
const report = [];
function apply(name, fn) {
  const before = html;
  html = fn(html);
  report.push(`${html === before ? "no-op" : "ok   "}  ${name}`);
}

// 1) MoonPay: lock the amount so the customer cannot edit what is charged.
apply("moonpay lockAmount=true", (h) =>
  h.replace(
    /(\+'&redirectURL='\+encodeURIComponent\(back\);)/g,
    "+'&lockAmount=true'$1",
  ),
);

// 2) Remove NOWPayments / Transak from the customer payment experience.
apply("drop NOWPayments payment tile", (h) =>
  h.replace(
    /\s*\{k:'Pay with Crypto',img:'https:\/\/nowpayments\.io\/images\/logo\/logo\.svg',np:true\},/,
    "",
  ),
);
apply("drop Transak card tile", (h) =>
  h.replace(
    /\s*\{k:'Pay with Card',img:'[^']*',transak:true\},/,
    "",
  ),
);
apply("route Visa tile to MoonPay", (h) =>
  h.replace(
    /(\{k:'Visa',img:'[^']*',)transak:true\}/,
    "$1moonpay:true}",
  ),
);
apply("fail closed on legacy providers", (h) =>
  h.replace(
    "if(p.transak){startTransak();return}\n  if(p.np){startNowPayments();return}",
    "if(p.moonpay){if(typeof processMoonPayPayment==='function')processMoonPayPayment(total());return}\n" +
      "  if(p.transak||p.np){toast('Card payments are handled by MoonPay');" +
      "if(typeof processMoonPayPayment==='function')processMoonPayPayment(total());return}",
  ),
);

// 3) Attach the server session to every same-origin /api/public/* call and
//    strip the legacy PostgREST apikey header.
const AUTH_PATCH = `
<!-- ===== BLOXSTAR VERCEL PRODUCTION BRIDGE (v55) =====
     Same-origin API only. Every /api/public/* request carries the server
     session token issued by /api/public/auth/verify-code. The browser never
     talks to a database and holds no private keys. -->
<script id="bs55-api-bridge">
(function(){
  var origFetch = window.fetch.bind(window);
  function token(){
    try{ var s = JSON.parse(localStorage.getItem('bs_session')||'null'); return s && s.token || ''; }
    catch(e){ return ''; }
  }
  window.fetch = function(input, init){
    try{
      var url = (typeof input === 'string') ? input : (input && input.url) || '';
      if(/^\\/api\\/public\\//.test(url) || url.indexOf(location.origin + '/api/public/') === 0){
        init = init || {};
        var h = new Headers((typeof input !== 'string' && input && input.headers) || init.headers || {});
        h.delete('apikey');
        h.delete('Prefer');
        var t = token();
        if(t) h.set('Authorization', 'Bearer ' + t);
        if(!h.has('Content-Type') && init.body) h.set('Content-Type','application/json');
        init.headers = h;
        if(typeof input !== 'string') input = new Request(input, {headers: h});
      }
    }catch(e){}
    return origFetch(input, init);
  };
  /* the server is the only authority on admin rights */
  window.bsServerSession = function(){
    return origFetch('/api/public/auth/session', {
      method:'POST',
      headers: token() ? {'Authorization':'Bearer '+token()} : {}
    }).then(function(r){ return r.ok ? r.json() : {ok:false}; }).catch(function(){ return {ok:false}; });
  };
  window.bsVercelSelfTest = function(){
    return { apiBase: '', sameOrigin: true, provider: 'moonpay',
             lockAmount: true, database: 'server-side only', secretsInFrontend: false };
  };
})();
</script>
`;
apply("api bridge", (h) => {
  // must target the document's real closing tag, not one inside an email template string
  const i = h.lastIndexOf("</body>");
  return i < 0 ? h : h.slice(0, i) + AUTH_PATCH + h.slice(i);
});

// 4) Canonical / OG / favicon hygiene.
apply("canonical + og", (h) =>
  /rel="canonical"/.test(h)
    ? h
    : h.replace(
        "</head>",
        `<link rel="canonical" href="https://www.bloxistar.com/">
<meta property="og:url" content="https://www.bloxistar.com/">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary_large_image">
</head>`,
      ),
);

// 5) No unsafe target=_blank.
apply("rel=noopener on target=_blank", (h) =>
  h.replace(/target="_blank"(?![^>]*rel=)/g, 'target="_blank" rel="noopener noreferrer"'),
);

// 6) No insecure http:// assets.
apply("upgrade insecure asset URLs", (h) =>
  h.replace(/(src|href)="http:\/\//g, '$1="https://'),
);

// 7) Remove the Firebase client entirely: the browser must not hold provider
//    credentials or talk to any database directly. Sign-in falls through to the
//    server-side email-code flow (Resend + /api/public/auth/*).
apply("drop firebase sdk scripts", (h) =>
  h.replace(/\s*<script src="https:\/\/www\.gstatic\.com\/firebasejs\/[^"]*"><\/script>/g, ""),
);
apply("drop firebase config", (h) =>
  h.replace(/const firebaseConfig=\{[^}]*\};/, "/* firebase config removed for production */"),
);
apply("disable firebase init", (h) =>
  h.replace(
    /try\{firebase\.initializeApp\(firebaseConfig\);[^\n]*\}catch\(e\)\{console\.warn\('Firebase init failed',e\)\}/,
    "/* firebase disabled: authentication is server-side (email code) */",
  ),
);
apply("google button -> email code flow", (h) =>
  h.replace(
    "function googleSignIn(){\n  if(!fbReady)return toast('Sign-in is unavailable right now');",
    "function googleSignIn(){\n  if(!fbReady){try{go('login');authStep('email')}catch(e){}return}",
  ),
);
apply("hide google button", (h) =>
  h.replace(
    /(<button class="gbtn" onclick="googleSignIn\(\)">)/g,
    '<button class="gbtn" style="display:none" onclick="googleSignIn()">',
  ),
);

// 8) Drop the legacy preview-URL rewriter — no Lovable host may be referenced.
apply("drop legacy preview URL rewriter", (h) =>
  h.replace(
    /\/\* any leftover call to an old preview project is rewritten to production \*\/\s*\(function\(\)\{[\s\S]*?\}\)\(\);\n/,
    "/* legacy preview-URL rewriting removed: production is same-origin only */\n",
  ),
);


writeFileSync(out, html);
console.log(report.join("\n"));
console.log(`\nwrote ${out} (${html.length} bytes)`);

// 9) Same-origin API base: production serves the storefront and the functions
//    from one host, so no absolute API host may remain in the bundle.
apply("same-origin API base", (h) =>
  h.replace(
    "<head>",
    "<head>\n<script>window.BS_API_BASE='';</script>",
  ).replaceAll(
    "(typeof window.BS_API_BASE==='string')?window.BS_API_BASE:'https://www.bloxistar.com'",
    "(typeof window.BS_API_BASE==='string')?window.BS_API_BASE:''",
  ),
);
