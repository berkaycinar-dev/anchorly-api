**🌐 Language / Dil:** [English](README.md) | Türkçe

# Anchorly API

[![CI](https://github.com/berkaycinar-dev/anchorly-api/actions/workflows/ci.yml/badge.svg)](https://github.com/berkaycinar-dev/anchorly-api/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-22-5FA04E?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Drizzle](https://img.shields.io/badge/ORM-Drizzle-C5F74F?logo=drizzle&logoColor=black)
![Vitest](https://img.shields.io/badge/Tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)

Görev ve alışkanlık takip uygulaması [Anchorly](https://github.com/berkaycinar-dev/Anchorly)'nin REST API'si. Her kullanıcının görevlerini, günlük rutinlerini, projelerini ve ayarlarını PostgreSQL'de saklar; böylece veriler kullanıcıyla birlikte cihazdan cihaza taşınabilir.

> **Durum:** veri API'si, hesaplar ve giriş tamamlandı ve test edildi. Frontend bağlandı, API Render'da, PostgreSQL ise Neon'da yayında. Resend ile e-posta gönderimi test modunda çalışıyor; herkese gönderim için doğrulanmış bir alan adı gerekiyor.

---

## Özellikler

**Hesaplar**

- **Kayıt ve giriş:** e-posta ve parolayla. Parolalar Argon2id ile özetlenir.
- **Kısa ömürlü erişim token'ları** (JWT, 15 dakika) ve **yenilenen refresh token'lar** (30 gün, her kullanımda uzar). Eski bir refresh token tekrar kullanılırsa o cihazın oturumu kapanır; ancak token yenilemeden sonraki 5 dakika içinde geri gelirse (örneğin yanıt kaybolduysa) bir kez daha kabul edilir.
- **Web ve mobil:** tarayıcılar refresh token'ı `HttpOnly` bir cookie'de tutar; mobil uygulama gövdede alır (bkz. [Kimlik doğrulama](#kimlik-doğrulama)).
- **E-posta doğrulama ve parola sıfırlama:** tek kullanımlık, süresi dolan bağlantılarla (24 saat ve 1 saat). Parola sıfırlanınca bütün cihazlardaki oturumlar kapanır.
- **Hesap yönetimi:** görünen adı, parolayı ve e-posta adresini değiştirme (yeni adrese giden bağlantıyla onaylanır; eski adrese bilgi verilir), aktif oturumları listeleme ve tek bir oturumu ya da diğer bütün cihazları kapatma, bütün verileri JSON olarak indirme, hesabı silme.
- **Sızmış parolalar reddedilir:** yeni parolalar k-anonimlikle [Have I Been Pwned](https://haveibeenpwned.com/Passwords) listesinde aranır; sunucudan yalnızca SHA-1 özetinin ilk 5 karakteri çıkar. Servise ulaşılamazsa kontrol atlanır ve günlüğe yazılır.
- **Koşulların kabulü:** kayıt `acceptTerms: true` ister ve sunucudaki koşul sürümünü (`src/constants/legal.js`) zamanıyla birlikte kaydeder. Kullanıcı nesnesinde `termsAccepted` vardır; sürüm değişince `false` olur ve `POST /me/terms` yeni kabulü kaydeder.
- **Kişisel erişim token'ları:** betikler ve MCP sunucusu gibi araçlar için. Kapsamlı (`tasks:read`, `tasks:write`, `projects:read`, `projects:write`, `routines:read`, `routines:write`) ve isteğe bağlı süreli `anc_…` token'lar; oturum açılmışken `/me/tokens` altında oluşturulur ve iptal edilir (bkz. [Kişisel erişim token'ları](#kişisel-erişim-tokenları)).
- **İstek sınırları:** giriş, kayıt, token, parola ve e-posta uç noktalarında; adres başına ve gerektiği yerde e-posta ya da kullanıcı başına sayılır. Ayrıca bütün veri uç noktalarında kullanıcı başına 15 dakikada 600 istek. Sayaçlar PostgreSQL'de tutulur, sunucu yeniden başlayınca sıfırlanmaz.

**Veriler**

- **Ayarlar:** tema, dil, yazı tipi ve hafta başlangıcı; her biri ayrı ayrı değiştirilebilir.
- **Projeler:** ekleme, yeniden adlandırma ve silme. Proje silinince görevleri aynı transaction içinde projeden ayrılır.
- **Rutinler:** ekran sırası sunucuda tutulur; her rutin ve gün için bir işaret saklanır.
- **Görevler:** frontend'deki biçimin aynısı (tarihsiz görev için `date: ""`, `order`, adımlar). Sürükle-bırak sıralaması ve ekleme, güncelleme ve silme işlemlerini tek transaction'da çalıştıran toplu işlem uç noktası.
- **İstemcinin ürettiği ID'ler:** frontend UUID'leri çevrimdışıyken de üretir. Aynı ekleme isteği iki kez gelirse kopya oluşmaz, mevcut kayıt döner.
- **Yumuşak silme:** silinen satırlar `deleted_at` zamanıyla 30 gün saklanır; sonra günlük temizlik onları, süresi dolmuş oturumlar, e-posta bağlantıları ve istek sınırı sayaçlarıyla birlikte kalıcı olarak siler.

**Her yerde**

- **Sıkı doğrulama:** her istek gövdesi Zod ile denetlenir. Bilinmeyen alanlar reddedilir; yazım hataları sessizce kaybolmaz.
- **Tek hata biçimi:** her hata `{ "error": { "code", "message", "details" } }` biçiminde döner. İç hataların ayrıntısı dışarı sızmaz.
- **Güvenlik başlıkları:** her yanıtta `helmet`. API yanıtları sıkı bir `default-src 'none'` politikası alır; `/docs` Swagger arayüzü yüklenebilsin diye varsayılan politikada kalır.
- **Düzenli loglar:** her istek için tek bir JSON satırı (yöntem, sorgusuz yol, durum kodu, süre) ve yanıtta da dönen bir `X-Request-Id`. Başlıklar, gövdeler, çerezler ve IP adresleri hiç yazılmaz; parola ve token'lar gizlenir. `/ping` ve `/health` loglanmaz.
- **Etkileşimli belge:** `/docs` adresinde OpenAPI 3. İstekleri doğrulayan Zod şemalarının aynısından üretilir.

---

## Tasarım kararları

| Konu                 | Karar                                                          | Neden                                                                                            |
| -------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Birincil anahtarlar  | Kullanıcı verisinde `(user_id, id)`                            | İki kullanıcı aynı demo ID'lerini aktarabilir; bir görev başka kullanıcının projesine bağlanamaz |
| Görev adımları       | `jsonb` sütunu                                                 | Adımlar her zaman göreviyle birlikte okunup yazılır                                              |
| Görev sırası         | `bigint`                                                       | Frontend yeni görevlerde `Date.now()` kullanıyor                                                 |
| İzinli değerler      | `text` + `CHECK` + Zod; `src/constants` içindeki tek listeden  | Veritabanı ile API hiçbir zaman ayrışmaz                                                         |
| Rutin işaretleri     | İşaret kaldırılınca satır kalır, `checked = false` olur        | Değişiklik diğer güncellemeler gibi eşitlenebilir                                                |
| Yerel ayar           | Veritabanları yerleşik `C.UTF-8` ayarını kullanır              | `lower('I')` Türkçe Windows dahil her makinede `i` olur                                          |
| Refresh token'lar    | Rastgele; veritabanında yalnızca SHA-256 özeti                 | Veritabanı sızsa bile onunla giriş yapılamaz                                                     |
| Oturumlar            | Her istekte veritabanında kontrol edilir                       | Çıkış ya da hesap silme, erişim token'ının süresi dolmasını beklemeden hemen etkili olur         |
| E-posta bağlantıları | Token adresin `#token=` kısmında, API'ye `POST` ile gönderilir | Token sunucu kayıtlarına düşmez; e-posta tarayıcıları bağlantıyı açarak token'ı harcayamaz       |
| Parolamı unuttum     | Her zaman `202`; iş yanıttan sonra yapılır                     | Ne yanıt ne de süresi, bir e-postanın kayıtlı olup olmadığını belli eder                         |
| Erişim token'ları    | `anc_` + 256 bit rastgele; yalnızca SHA-256 özeti; kapsamlı    | Sızan bir token yalnızca kapsamındaki veriye ulaşır, hesaba asla; iptal edilebilir               |

---

## Kimlik doğrulama

1. `POST /auth/register` ya da `POST /auth/login`; kullanıcıyı, bir **erişim token'ı** ve token'ın süresini döndürür.
2. Erişim token'ını `/health` ve `/auth/*` dışındaki her uç noktaya `Authorization: Bearer <token>` başlığıyla gönderilir.
3. Süresi dolunca (`401`) `POST /auth/refresh` ile yeni bir çift alınır. Eski refresh token artık çalışmaz.

| İstemci               | Refresh token nasıl taşınır                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tarayıcı (varsayılan) | `anchorly_refresh` cookie'si: `HttpOnly`, `Secure`, `SameSite=Strict`, yalnızca `AUTH_COOKIE_PATH` altında. Hiçbir yanıt gövdesinde görünmez           |
| Mobil uygulama        | Girişte `X-Anchorly-Client: mobile` başlığı gönderilir. Token gövdede gelir; `/auth/refresh` ve `/auth/logout` isteklerinde de gövdede geri gönderilir |

### Kişisel erişim token'ları

Parola ya da refresh token tutmaması gereken betikler ve araçlar için (örneğin [Anchorly MCP sunucusu](https://github.com/berkaycinar-dev/anchorly-mcp)).

1. Oturum açılmışken `POST /me/tokens`; ad, kapsamlar ve isteğe bağlı `expiresInDays` (7, 30, 90 ya da 365, varsayılan 90; `null` süresizdir) gönderilir. Yanıt token'ın tamamını bir kez içerir; sunucu yalnızca SHA-256 özetini ve gösterim için ilk karakterlerini (`prefix`) saklar.
2. Erişim token'ı gibi gönderilir: `Authorization: Bearer anc_…`.
3. `DELETE /me/tokens/{id}` token'ı hemen iptal eder. Bir kullanıcının en fazla 10 aktif token'ı olabilir.

| Kapsam           | İzin verdiği                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `tasks:read`     | `GET /tasks`                                                                                              |
| `tasks:write`    | Görev ekleme, değiştirme, sıralama ve silme, tekrarlayan seriyi durdurma                                  |
| `projects:read`  | `GET /projects`                                                                                           |
| `projects:write` | Proje ekleme, yeniden adlandırma, renk değiştirme ve silme (silinen projenin görevleri projesiz kalır)    |
| `routines:read`  | `GET /routines`, `GET /routines/checks`                                                                   |
| `routines:write` | Rutin ekleme, yeniden adlandırma, sıralama ve silme, bir gün için rutini işaretleme veya işareti kaldırma |

Kapsam dışındaki istek `403 INSUFFICIENT_SCOPE` alır. Hesap, parola, e-posta, oturumlar, ayarlar, dışa aktarma, içe aktarma, çıkış ve token yönetimi her zaman oturum ister (`403 SESSION_REQUIRED`); bu yüzden bir token başka token oluşturamaz. Başarısız token denemeleri adres başına sınırlıdır (15 dakikada 20), `last_used_at` en fazla 5 dakikada bir yazılır ve token hiçbir kayda düşmez. Kapsam listesi `src/constants/personalAccessTokens.js` içindedir; veritabanındaki `CHECK` ve istek şeması da buradan beslenir.

### Uzak MCP istemcileri için OAuth

Claude'un web, masaüstü ve mobil uygulamaları Anchorly'yi `<OAUTH_ISSUER>/mcp` adresiyle özel bağlayıcı olarak ekler ve yapıştırılan token yerine OAuth 2.1 ile giriş yapar. Bu API hem yetkilendirme sunucusu hem korunan kaynaktır: [anchorly-mcp](https://github.com/berkaycinar-dev/anchorly-mcp) paketinin araçlarını (git bağımlılığı, stdio sunucusuyla aynı araçlar) Streamable HTTP üzerinden sunar. `OAUTH_ISSUER` verilmedikçe kapalıdır.

- `POST /mcp` yalnızca `<OAUTH_ISSUER>/mcp` için verilmiş OAuth erişim token'ını kabul eder; diğerleri `401` ve `WWW-Authenticate: Bearer resource_metadata="<OAUTH_ISSUER>/.well-known/oauth-protected-resource/mcp"` alır, bu da Claude'un girişini başlatır. Token süreç içinde veritabanından denetlenir.
- Durumsuz: her istek çağırana bağlı yeni bir MCP sunucusu alır. Araçlar aynı token'la bu API'nin kendi REST uç noktalarını loopback üzerinden (`http://127.0.0.1:PORT`) çağırır; doğrulama, kapsamlar, hız sınırları ve last-write-wins diğer istemcilerdeki gibi çalışır. `GET`/`DELETE /mcp` `405` döner.

| Uç nokta                                        | Görevi                                                                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /.well-known/oauth-authorization-server`   | RFC 8414 meta verisi                                                                                                                                   |
| `GET /.well-known/oauth-protected-resource/mcp` | `/mcp` kaynağının RFC 9728 meta verisi                                                                                                                 |
| `POST /mcp`                                     | Uzak MCP (Streamable HTTP, durumsuz)                                                                                                                   |
| `POST /oauth/register`                          | RFC 7591 dinamik istemci kaydı (yalnızca public istemciler)                                                                                            |
| `GET /oauth/authorize`                          | İstemciyi, yönlendirme adresini, PKCE'yi (S256), kapsamı ve kaynağı denetler, tarayıcıyı uygulamanın onay sayfasına (`APP_URL/oauth/consent`) gönderir |
| `GET`/`POST /oauth/consent`                     | İmzalı isteğin ayrıntıları; giriş yapmış kullanıcının kararı (yalnızca oturum)                                                                         |
| `POST /oauth/token`                             | `authorization_code` ve `refresh_token` (form kodlu)                                                                                                   |
| `POST /oauth/revoke`                            | RFC 7009 iptal                                                                                                                                         |
| `GET`/`DELETE /me/connections`                  | Ayarlar'daki bağlı uygulamalar; bağlantıyı kesmek izni hemen bitirir                                                                                   |

- İstemciler izinli bir sunucudaki (`OAUTH_CIMD_HOSTS`, varsayılan `claude.ai`) Client ID Metadata Document ile ya da kayıt olarak tanıtılır. Yönlendirme adresleri https ya da loopback olmalı; loopback adresleri her portla eşleşir (Claude Code).
- İzin kişisel erişim token'larının kapsamlarını kullanır; aynı kapsam denetimi geçerlidir ve hesap uç noktaları kapalı kalır (`SESSION_REQUIRED`). Erişim token'ı (`anco_…`) 1 saat, yenileme token'ı (`ancr_…`) 30 gün geçerlidir ve her kullanımda yenilenir; değiştirilen yenileme token'ı 2 dakika daha çalışır, sonra yeniden kullanılması izni bitirir. İki kez kullanılan yetki kodu oluşturduğu izni bitirir. Yalnızca SHA-256 özetleri saklanır.
- Yetkilendirme isteği onay sayfasına `JWT_SECRET` ile imzalı bir JWT olarak gider (10 dakika); kullanıcı onaylayana kadar hiçbir şey saklanmaz. Yanıtlarda `iss` vardır (RFC 9207).

E-postalar frontend'e bağlantı verir (`APP_URL/verify-email#token=…`, `APP_URL/reset-password#token=…`, `APP_URL/confirm-email#token=…`). Gönderim ayrıntıları [E-posta gönderimi](#e-posta-gönderimi) bölümündedir.

---

## E-posta gönderimi

Doğrulama ve parola sıfırlama e-postaları [Resend](https://resend.com) ile HTTPS üzerinden gönderilir.

- **Geliştirme ve testler:** `MAIL_PROVIDER=console` her e-postayı, bağlantısıyla birlikte, sunucu konsoluna yazar. Hiçbir şey gönderilmez.
- **Üretim:** `MAIL_PROVIDER=resend`; `RESEND_API_KEY` ve `MAIL_FROM` barındırma ayarlarında (Render) girilir. Anahtar asla commit'lenmez.
- **Hatalar güvenlidir:** Resend bir e-postayı reddederse kayıt yine de başarılı olur, sebep sunucu günlüğüne yazılır (örneğin `Resend rejected the email with status 403: ...`). `POST /auth/resend-verification` bu durumda `503 EMAIL_NOT_SENT` döner.

**Şu anki durum:** gönderim Resend'in test modunda çalışıyor. Test göndericisi `onboarding@resend.dev` yalnızca Resend hesabının sahibinin adresine e-posta ulaştırır. Başkalarına e-posta gitmez, ret günlüğe yazılır. Kullanıcıların Resend hesabı açması gerekmez; yalnızca API anahtarının sahibinde hesap olması yeter.

**Her kullanıcıya e-posta göndermek için:**

1. Bir alan adı (domain) gerekir.
2. Alan adı Resend'e eklenir (bölge Ireland, Frankfurt'taki Render'a en yakını), SPF ve DKIM DNS kayıtları alan adı sağlayıcısında girilir, ardından doğrulanır.
3. `MAIL_FROM` bu alan adındaki bir adres olur, örneğin `Anchorly <no-reply@alan-adi.example>`. Kodda değişiklik gerekmez.

**Neden Gmail ya da düz SMTP değil:**

- Ücretsiz Render web servisleri 25, 465 ve 587 numaralı SMTP portlarına çıkışı engeller (Eylül 2025'ten beri); bu yüzden Gmail dahil her SMTP girişi zaman aşımına düşer. Ücretli bir instance (aylık yaklaşık 7 dolardan başlar) engeli kaldırır.
- Gmail kişisel bir adresten gönderir, günde yaklaşık 500 mesaja izin verir ve hesap parolası değişince uygulama parolası çalışmaz olur.
- Resend HTTPS (443 portu) üzerinden çalışır; Render bu portu engellemez.

---

## Kullanılan teknolojiler

- Node.js 22 ve Express 5 (JavaScript, ES modülleri)
- PostgreSQL 17, Drizzle ORM ve Drizzle Kit migration'ları
- Doğrulama ve OpenAPI belgesi için Zod 4
- Argon2id (`@node-rs/argon2`), JWT (`jose`), `express-rate-limit`, e-posta için Resend
- Gerçek bir test veritabanına karşı Vitest ve Supertest
- ESLint, Prettier ve GitHub Actions

---

## Kurulum

### 1. Gereksinimler

- Node.js 22
- PostgreSQL 17

Sistem dili Türkçe olan Windows'ta PostgreSQL yükleyicisi `locale name "Turkish_Türkiye.1254" contains non-ASCII characters` hatasıyla yarım kalabilir. Bu durumda veritabanı kümesi `initdb --locale=C` ile elle oluşturulur, sonra `pg_ctl register` ile hizmet olarak kaydedilir.

### 2. Rol ve veritabanları

`postgres` süper kullanıcısıyla bağlanıp (örneğin `psql -U postgres`) şu komutlar çalıştırılır:

```sql
CREATE ROLE anchorly WITH LOGIN PASSWORD 'bir_parola_sec';
CREATE DATABASE anchorly_dev OWNER anchorly TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8';
CREATE DATABASE anchorly_test OWNER anchorly TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8';
```

Testler, adı `_test` ile bitmeyen hiçbir veritabanına dokunmaz.

### 3. Ayarlar ve çalıştırma

```bash
git clone https://github.com/berkaycinar-dev/anchorly-api.git
cd anchorly-api
npm install
cp .env.example .env
cp .env.test.example .env.test
```

`.env` ve `.env.test` dosyalarında `change_me` yerine veritabanı parolası yazılır. `.env` dosyasındaki `JWT_SECRET` de en az 32 karakterlik rastgele bir metinle değiştirilir; örneğin şu komutun çıktısıyla:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Sonra:

```bash
npm run db:migrate
npm run db:seed
npm run dev
```

http://localhost:3000/docs adresinde `POST /auth/login` ile `dev@anchorly.local` / `devpassword` olarak giriş yapılır, dönen `accessToken` değeri **Authorize** düğmesine yapıştırılır ve diğer uç noktalar denenebilir.

Çalışan bir sunucuyu baştan sona kontrol etmek için ikinci bir terminalde `npm run smoke` çalıştırılır (ya da `npm run smoke -- https://api.example.com`). Verilen adres API'nin kendi adresidir (örneğin Render adresi), frontend'deki `/api` vekili değil. Betik geçici bir hesap açar; giriş, veriler, oturumlar ve çıkış adımlarından geçer ve hesabı yeniden siler.

### Ortam değişkenleri

| Değişken                   | Varsayılan                           | Amaç                                                                                                                                                                 |
| -------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                 | boş                                  | `production` aşağıdaki üretim denetimlerini açar (Render'da `render.yaml` ayarlar)                                                                                   |
| `PORT`                     | `3000`                               | Sunucunun portu                                                                                                                                                      |
| `DATABASE_URL`             | zorunlu                              | PostgreSQL bağlantı adresi                                                                                                                                           |
| `TRUST_PROXY`              | boş (kapalı)                         | API'nin önündeki proxy sayısı (tek bir yük dengeleyicinin arkasında `1`). İstek sınırlarında doğru istemci adresi için gerekli. `true` ve adres listeleri reddedilir |
| `LOG_LEVEL`                | `info`                               | `fatal`, `error`, `warn`, `info`, `debug`, `trace` ya da `silent`                                                                                                    |
| `JWT_SECRET`               | zorunlu                              | En az 32 karakter; erişim token'larını imzalar                                                                                                                       |
| `ACCESS_TOKEN_TTL_SECONDS` | `900`                                | Erişim token'ının süresi (60–3600)                                                                                                                                   |
| `REFRESH_TOKEN_TTL_DAYS`   | `30`                                 | Refresh token'ın süresi, her yenilemede uzar (1–90)                                                                                                                  |
| `AUTH_COOKIE_PATH`         | `/auth`                              | Refresh cookie'sinin yolu. Tarayıcının kullandığı yol olmalı; örneğin proxy arkasında `/api/auth`                                                                    |
| `AUTH_COOKIE_SECURE`       | `true`                               | Refresh cookie'si yalnızca HTTPS üzerinden gönderilir                                                                                                                |
| `MAIL_PROVIDER`            | `console`                            | `console` e-postaları konsola yazar, `resend` gönderir                                                                                                               |
| `MAIL_FROM`                | `Anchorly <no-reply@anchorly.local>` | Gönderen adresi                                                                                                                                                      |
| `RESEND_API_KEY`           | boş                                  | `MAIL_PROVIDER=resend` iken zorunlu                                                                                                                                  |
| `APP_URL`                  | `http://localhost:5173`              | E-posta bağlantılarında kullanılan frontend adresi                                                                                                                   |
| `OAUTH_ISSUER`             | boş (OAuth kapalı)                   | Bu API'nin herkese açık adresi, OAuth issuer                                                                                                                         |
| `OAUTH_CIMD_HOSTS`         | `claude.ai`                          | Client ID Metadata Document'ları alınan sunucular (virgülle); boş bırakılırsa bu yöntem kapanır                                                                      |

Bir değer eksik ya da geçersizse sunucu açılmaz ve hangisi olduğunu söyler.

`NODE_ENV=production` iken yalnızca geliştirici makinesinde güvenli olan ayarlarla da açılmaz: `true` olmayan `AUTH_COOKIE_SECURE`, `https` olmayan `APP_URL`, `MAIL_PROVIDER=console` ve elle yazılmış görünen bir `JWT_SECRET` (`secret`, `change_me` gibi bir sözcük ya da 16'dan az farklı karakter). `npm run db:seed` orada çalışmaz. Geliştirme ve testte davranış değişmez.

---

## Komutlar

| Komut                  | Ne yapar                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `npm run dev`          | Sunucuyu başlatır, dosya değişince yeniden başlatır, logları okunur gösterir                  |
| `npm start`            | Sunucuyu başlatır                                                                             |
| `npm run db:generate`  | `src/db/schema` içindeki değişikliklerden migration üretir                                    |
| `npm run db:migrate`   | Bekleyen migration'ları `.env`'deki veritabanına uygular                                      |
| `npm run db:seed`      | Geliştirme kullanıcısını ekler (`dev@anchorly.local` / `devpassword`, e-postası doğrulanmış)  |
| `npm run db:create`    | `DATABASE_URL`'deki veritabanını oluşturur (CI kullanır)                                      |
| `npm run db:cleanup`   | Eski silinmiş satırları ve süresi dolmuş kayıtları hemen temizler (sunucu bunu her gün yapar) |
| `npm run lint`         | ESLint'i çalıştırır                                                                           |
| `npm run format`       | Projeyi Prettier ile biçimlendirir                                                            |
| `npm run format:check` | Biçimi değiştirmeden denetler                                                                 |
| `npm run smoke`        | Çalışan bir sunucuya karşı uçtan uca kontrol yapar                                            |
| `npm test`             | Bütün testleri bir kez çalıştırır                                                             |
| `npm run test:watch`   | Testleri izleme modunda çalıştırır                                                            |

---

## API'ye genel bakış

| Yöntem ve adres                                             | Amaç                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /health`                                               | API'yi ve veritabanını kontrol eder                                      |
| `POST /auth/register`, `POST /auth/login`                   | Hesap açar ya da giriş yapar                                             |
| `POST /auth/refresh`, `POST /auth/logout`                   | Yeni token'lar alır, bu oturumdan çıkar                                  |
| `POST /auth/verify-email`, `POST /auth/resend-verification` | E-posta adresini doğrular, yeni bağlantı gönderir                        |
| `POST /auth/forgot-password`, `POST /auth/reset-password`   | Sıfırlama bağlantısı ister, yeni parola belirler                         |
| `GET`, `PATCH`, `DELETE /me`                                | Hesabı okur, görünen adı değiştirir, hesabı siler                        |
| `POST /me/password`                                         | Parolayı değiştirir ve diğer cihazlardan çıkış yapar                     |
| `POST /me/email`                                            | Yeni e-posta adresine onay bağlantısı gönderir                           |
| `GET`, `POST /me/tokens`                                    | Kişisel erişim token'larını listeler ve oluşturur                        |
| `DELETE /me/tokens/{id}`                                    | Kişisel erişim token'ını iptal eder                                      |
| `POST /me/terms`                                            | Güncel kullanım koşullarını kabul eder                                   |
| `POST /auth/confirm-email-change`                           | Bağlantıdaki token'la yeni e-posta adresine geçer                        |
| `GET`, `DELETE /me/sessions`                                | Aktif oturumları listeler, diğer bütün cihazlardan çıkış yapar           |
| `DELETE /me/sessions/{id}`                                  | Tek bir oturumu kapatır                                                  |
| `GET /me/export`                                            | Bütün verileri JSON dosyası olarak indirir (doğrulanmış e-posta gerekir) |
| `GET`, `PATCH /me/settings`                                 | Ayarları okur ve değiştirir                                              |
| `GET`, `POST /projects`                                     | Projeleri listeler ve ekler                                              |
| `PATCH`, `DELETE /projects/{id}`                            | Projeyi yeniden adlandırır ve siler                                      |
| `GET`, `POST /routines`                                     | Rutinleri listeler ve ekler                                              |
| `GET /routines/checks`                                      | Aktif rutinlerin işaretlerini listeler                                   |
| `POST /routines/reorder`                                    | Rutinlerin görünüm sırasını kaydeder                                     |
| `PATCH`, `DELETE /routines/{id}`                            | Rutini yeniden adlandırır ve siler                                       |
| `PUT /routines/{id}/checks/{date}`                          | Bir rutini o gün için işaretler ya da işareti kaldırır                   |
| `GET`, `POST /tasks`                                        | Görevleri listeler ve ekler                                              |
| `PATCH`, `DELETE /tasks/{id}`                               | Görevi değiştirir ve siler                                               |
| `POST /tasks/reorder`                                       | Sürükle-bırak sonrası sırayı kaydeder                                    |
| `POST /tasks/bulk`                                          | Birden çok görev işlemini tek transaction'da çalıştırır                  |
| `POST /tasks/series/{repeatGroupId}/stop`                   | Tekrarlayan seriyi bir günden sonra durdurur (aşağıya bakın)             |

Tekrarlayan görevler, ortak bir `repeatGroupId` ile gün başına bir görev olarak saklanır; uygulama kopyaları 120 gün ileriye kadar oluşturur ve `repeat` değeri `none` olmayan en son kopyadan tamamlar. Seriyi `{ "endDate": "YYYY-MM-DD" }` ile durdurmak, o günden sonraki tamamlanmamış kopyaları kaldırır ve kalan her kopyada (öncekiler, bitiş günü ve sonradan tamamlanmış olanlar) `repeat` değerini `none` yapar; böylece hiçbir istemci kopyaları yeniden oluşturmaz. Kopyalar `repeatGroupId`'yi korur, seri arşivde görünmeye devam eder. Migration gerekmez, mevcut sütunlar kullanılır.

Her alanı ve hatayı içeren tam tarif `/docs` ve `/openapi.json` adreslerinde.

---

## Testler

- Testler gerçek bir PostgreSQL veritabanında (`anchorly_test`) çalışır. Migration'lar bir kez uygulanır, her testten önce bütün tablolar boşaltılır.
- `test/isolation.test.js` her yazma uç noktasını ikinci bir kullanıcının verisiyle dener ve güncelleme zamanlarına kadar hiçbir şeyin değişmediğini doğrular. Kapsanmayan yeni bir tablo eklenirse başarısız olur.
- `test/requireAuth.test.js` belgelenen her korumalı uç noktaya token'sız istek gönderir.
- `test/openapi.test.js`, belgede eksik bir route olduğunda ya da bir yanıt belgelenen biçimden saptığında başarısız olur.
- `test/rateLimits.test.js` ve `test/trustProxy.test.js` her sınırı ve bir istemcinin sahte `X-Forwarded-For` başlığıyla sınırları atlatamadığını kontrol eder.
- `test/securityHeaders.test.js`, `test/breachedPassword.test.js`, `test/emailChange.test.js` ve `test/cleanupService.test.js` güvenlik işlerini kapsar: başlıklar, sızmış parolalar, e-posta değiştirme ve temizlik. `test/terms.test.js` kayıttaki onayı ve `POST /me/terms`'i kapsar.
- `test/smoke.test.js`, `scripts/smoke.js` betiğini test sürecinde açılan gerçek bir sunucuya karşı çalıştırır.
- GitHub Actions her push'ta üretim bağımlılıklarını tarar, lint, biçim kontrolü ve bütün testleri PostgreSQL 17'ye karşı çalıştırır. Dependabot her hafta güncelleme PR'ları açar.

---

## Klasör yapısı

```text
src/
├── constants/    izinli değerler, istek sınırları, e-posta token süreleri, geliştirme kullanıcısı
├── db/
│   ├── schema/   Drizzle tablo tanımları
│   ├── client.js bağlantı havuzu
│   ├── migrations.js
│   └── seedDevUser.js
├── docs/         OpenAPI belgesi ve yanıt şemaları
├── jobs/         günlük temizlik takvimi
├── lib/          hatalar, parolalar, token'lar, cookie'ler, cihaz adları
├── mail/         e-posta göndericileri (konsol, Resend) ve mesaj metinleri (TR, EN)
├── mappers/      veritabanı satırı ↔ frontend görev biçimi
├── middleware/   giriş kontrolü, doğrulanmış e-posta, istek sınırları, doğrulama, hatalar
├── routes/       her kaynak için bir Express router
├── schemas/      Zod istek şemaları
├── services/     iş kuralları ve sorgular
├── app.js        Express uygulamasını kurar
├── config.js     ortam değişkenleri
└── server.js     sunucuyu başlatır
drizzle/          üretilen SQL migration'ları
scripts/          migrate, seed, veritabanı oluşturma, temizlik, duman testi
test/             testler ve test yardımcıları
```

---

## Bilinen sınırlamalar

- CORS listesi yok. Üretimde frontend API'ye aynı kökenli bir vekil üzerinden eriştiği için gerekmiyor; mobil uygulama için gerekecek.
- Have I Been Pwned'e ulaşılamazsa sızmış parola kontrolü parolayı geçirir.
- 30 günden uzun çevrimdışı kalan bir cihaz, başka bir cihazda silinmiş bir kaydı geri getirebilir; o zamana kadar silinmiş satır temizlenmiş olur.
- Ücretsiz barındırma planı 15 dakika istek almazsa uykuya geçer; duraklamadan sonraki ilk istek bir dakikaya kadar sürebilir.
- E-postalar Resend'in test modunda gider: alan adı doğrulanana kadar yalnızca Resend hesabının sahibi olan adres e-posta alır (bkz. [E-posta gönderimi](#e-posta-gönderimi)).
- E-posta değişince eski adrese giden bilgi e-postasında henüz geri alma bağlantısı ve destek adresi yok.
- Dosya ekleri kabul edilir ama yok sayılır; ayrı bir depolamaya taşınacaklar.

---

## Yol haritası

- [x] Görevler, rutinler, projeler ve ayarlar için REST API
- [x] OpenAPI belgesi ve sürekli entegrasyon
- [x] Kayıt, giriş, e-posta doğrulama, parola sıfırlama, oturumlar, veri dışa aktarma ve hesap silme
- [x] Frontend'in bağlanması ve çevrimdışı değişikliklerin eşitlenmesi
- [ ] Dosya eklerinin nesne depolamaya taşınması
- [x] Yayına alma (Render ve Neon, şema `render.yaml` içinde)
- [x] Güvenlik sıkılaştırması: başlıklar, genel istek sınırı, kalıcı sayaçlar, sızmış parola kontrolü, e-posta değiştirme, günlük temizlik, bağımlılık taraması
- [x] Kayıtta koşul onayının kaydı; koşullar değişince yeniden onay
- [ ] Her adrese e-posta gönderimi (doğrulanmış alan adı gerekir)
- [x] MCP sunucusu gibi araçlar için kapsamlı kişisel erişim token'ları

---

## Lisans

Bu proje kişisel ve portföy amaçlı geliştirilmiştir.

---

**Geliştirici:** [berkaycinar-dev](https://github.com/berkaycinar-dev)
