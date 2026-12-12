# نصب کشوی سینی

[English](INSTALL.md) · **فارسی**

کشوی سینی یک افزونه GNOME Shell 50 است. این افزونه **خودش** پروتکل سینی را
پیاده‌سازی نمی‌کند: به یک میزبان AppIndicator / StatusNotifierItem موجود نیاز
دارد که آیتم‌های پنل با نقش `appindicator-*` منتشر کند. میزبان‌های
پشتیبانی‌شده آیکون‌های قدیمی XEmbed/X11 را هم از طریق `Shell.TrayManager`
مدیریت می‌کنند و کشوی سینی آن‌ها را با همان قرارداد ردیابی می‌کند.

برای مرور امکانات و نحوه استفاده، [README.fa.md](README.fa.md) را ببینید.

## پیش‌نیازها

- GNOME Shell **50.x** (بررسی‌شده با 50.1).
- یک میزبان سینی پشتیبانی‌شده که نصب و فعال باشد:
  - `ubuntu-appindicators@ubuntu.com` (پیش‌فرض اوبونتو)، یا
  - `appindicatorsupport@rgcjonas.gmail.com`.
- `gnome-extensions` و `glib-compile-schemas` (بخشی از نصب معمول میزکار GNOME).
- `sha256sum` اگر می‌خواهید آرشیو انتشار را بررسی کنید.

بررسی کنید چه چیزی فعال است:

```sh
gnome-extensions list --enabled | grep -E 'appindicator|tray-drawer'
```

## نصب از فایل ZIP انتشار

فایل `tray-drawer@local.shell-extension.zip` و `SHA256SUMS` را در یک پوشه
بگذارید، سپس آرشیو را بررسی کنید:

```sh
sha256sum -c SHA256SUMS
```

خط مورد انتظار این است:

```text
tray-drawer@local.shell-extension.zip: OK
```

نصبش کنید:

```sh
gnome-extensions install --force tray-drawer@local.shell-extension.zip
```

`gnome-extensions install` معمولاً شِمای GSettings را در پوشه نصب کامپایل
می‌کند. برای اینکه این مرحله صریح باشد و اگر نصب‌کننده این کار را نکرد جبران
شود:

```sh
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/schemas"
```

حالا **از حساب خارج شوید و دوباره وارد شوید**. GNOME Shell پوشه‌های افزونه را
فقط هنگام راه‌اندازی فهرست می‌کند و GNOME 50 ماژول‌های ES افزونه را برای کل نشست
کش می‌کند. غیرفعال و دوباره فعال کردن، بعد از نصب اول یا به‌روزرسانی کافی نیست.

بعد از ورود دوباره، افزونه را فعال کنید و وضعیتش را بررسی کنید:

```sh
gnome-extensions enable tray-drawer@local
gnome-extensions info tray-drawer@local
```

`Enabled: Yes` و `State: ENABLED` (یا `ACTIVE`) همان چیزی است که می‌خواهید.
شِورون در پنل فقط بعد از آن ظاهر می‌شود که میزبان حداقل یک آیکون سینی منتشر کند.
برنامه‌هایی که بعداً ثبت‌نام می‌کنند به‌طور خودکار شناسایی می‌شوند.

## نصب از نسخه کاری

از ریشه مخزن:

```sh
install -d "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local"
cp metadata.json extension.js iconStore.js drawer.js stylesheet.css \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/"
cp -r schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/"
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/schemas"
```

از حساب خارج شوید و دوباره وارد شوید، سپس:

```sh
gnome-extensions enable tray-drawer@local
gnome-extensions info tray-drawer@local
```

روش نسخه کاری فقط فایل‌های زمان اجرا را کپی می‌کند. آزمون‌ها، ابزارها و مستندات
در مخزن می‌مانند.

## به‌روزرسانی

فایل ZIP جدید را روی نسخه قبلی نصب کنید:

```sh
gnome-extensions install --force tray-drawer@local.shell-extension.zip
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/schemas"
```

از حساب خارج شوید و دوباره وارد شوید. بدون این کار، Shell ماژول قدیمی را اجرا
می‌کند حتی اگر فایل‌های روی دیسک تغییر کرده باشند.

تنظیم `hidden-icons` در به‌روزرسانی‌ها و چرخه‌های غیرفعال/فعال شدن حفظ می‌شود.
برنامه‌ای که دوباره راه‌اندازی می‌شود، وقتی میزبان همان `uniqueId` را دوباره
استفاده کند، به همان جای قبلی برمی‌گردد.

## حذف

اول غیرفعال کنید تا افزونه همه آیکون‌های جابه‌جاشده را به پنل برگرداند، سپس حذف
کنید:

```sh
gnome-extensions disable tray-drawer@local
gnome-extensions uninstall tray-drawer@local
```

برای پاک کردن چیدمان ذخیره‌شده هم:

```sh
gsettings reset-recursively org.gnome.shell.extensions.traydrawer
```

اگر CLI در نشست شما نمی‌تواند حذف کند، پس از غیرفعال کردن افزونه پوشه نصب را
دستی حذف کنید:

```sh
rm -rf "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local"
```

اگر دکمه پنل بعد از حذف هنوز دیده می‌شود، از حساب خارج شوید و دوباره وارد شوید؛
ممکن است نشست در حال اجرا هنوز ماژول قدیمی را بارگذاری‌شده داشته باشد.

## عیب‌یابی

### شِورونی در پنل نیست

کشوی سینی تا وقتی میزبان حداقل یک آیکون سینی منتشر نکند بی‌اثر می‌ماند. میزبان
را بررسی کنید و ژورنال را بخوانید:

```sh
gnome-extensions list --enabled | grep -E 'appindicator|tray-drawer'
journalctl --user -b -o cat /usr/bin/gnome-shell | grep -i 'tray drawer'
```

- `Tray Drawer attached to N tray icon(s)` — کار می‌کند.
- `AppIndicator host found, but it has not exposed any tray icons yet` — میزبان
  نصب و فعال است، اما هیچ برنامه‌ای آیتم سینی ثبت نکرده است. یک برنامه سینی را
  اجرا یا دوباره راه‌اندازی کنید.
- `No AppIndicator host found, so Tray Drawer stays inert` — در ۱۵ ثانیه نخست
  هیچ میزبان پشتیبانی‌شده‌ای پیدا نشد. یک میزبان نصب و فعال کنید، سپس نشست را
  دوباره راه‌اندازی کنید.

### افزونه بعد از نصب فهرست نمی‌شود

GNOME Shell پوشه‌های افزونه را هنگام راه‌اندازی اسکن می‌کند. پیش از اجرای
`gnome-extensions info tray-drawer@local` از حساب خارج شوید و دوباره وارد شوید.
`Alt+F2` → `r` پوشه‌های افزونه را دوباره اسکن نمی‌کند.

### تغییرات بعد از نصب دوباره اعمال نمی‌شوند

GNOME 50 ماژول‌های افزونه را برای هر نشست کش می‌کند. خروج و ورود کامل لازم است؛
غیرفعال و دوباره فعال کردن افزونه ماژول را بارگذاری دوباره نمی‌کند.

### کشو چیز غیرمنتظره‌ای را فهرست می‌کند یا برنامه‌ای را جا می‌اندازد

هر آیکون میزبانی که زیر نقش `appindicator-*` و **با یک `button.container`
واقعی** منتشر شود ردیابی می‌شود. این شامل آیتم‌های StatusNotifierItem و
آیکون‌های قدیمی XEmbed/X11 است. نشانگرهای خود GNOME، اعلان‌ها، تنظیمات سریع،
ساعت و دکمه‌های افزونه‌های دیگر عمداً بیرون دامنه‌اند. برنامه‌هایی که از هیچ‌یک از
دو بخش میزبان ثبت‌نام نمی‌کنند ظاهر نمی‌شوند.

آیتمی که میزبان پنهان کرده است تا زمانی که نمایشش ندهد فهرست نمی‌شود. نشانگرهای
منفعل سیستم به همین روش از کشو بیرون می‌مانند.

### کلیک راست روی آیکون قدیمی داخل کشو کاری نمی‌کند

آیکون‌های قدیمی XEmbed کلیک چپ/میانی و اسکرول عادی خود را حفظ می‌کنند، اما منوی
زمینه آن‌ها یک پنجره بومی X11 از نوع override-redirect است. این پنجره نمی‌تواند
بالای رابط GNOME Shell رسم شود، بنابراین کلیک‌های ثانویه روی آن تا وقتی در کشوست
مصرف می‌شوند. برای استفاده از منوی زمینه، آیکون را به پنل برگردانید. این
محدودیت بر اساس پیشوند `legacy:` در شناسه میزبان است؛ منوهای کلیک راست
StatusNotifierItem تحت تأثیر نیستند.

### آیکون بعد از به‌روزرسانی در پنل ظاهر می‌شود، هرچند در کشو بود

از حساب خارج شوید و دوباره وارد شوید: ممکن است ماژول قدیمی هنوز در حال اجرا
باشد، یا میزبان آیکون را دوباره ثبت کرده و هم‌سازی ۱۰ ثانیه‌ای بعدی هنوز اجرا
نشده باشد.

### ناوبری با صفحه‌کلید

دکمه پنل قابل فوکوس است، اما <kbd>Enter</kbd>/<kbd>Space</kbd> کشو را باز
نمی‌کنند. کلیک روی شِورون و <kbd>Esc</kbd> برای بستن، تعامل‌های پشتیبانی‌شده
هستند.

### بنرهای اعلان

منوی یک نشانگر که از کشو باز شود، بنرهای اعلان را مسدود نمی‌کند. GNOME بعد از
بازوالددهی آیکون نمی‌تواند کادر پنل مالک آن را تشخیص دهد. این فقط ظاهری است.

## یادداشت‌های بسته‌بندی

UUID یعنی `tray-drawer@local` عمداً یک شناسه محلی/نصب دستی است. این انتشار از
طریق GitHub توزیع می‌شود، نه extensions.gnome.org؛ انتشار در آنجا به UUID
یکتای جهانی و شناسه شِمای تنظیمات متناظر نیاز دارد.

آرشیو انتشار از این مخزن با فرمان زیر ساخته می‌شود:

```sh
./tools/package.sh
```

آرشیو فقط فایل‌های زمان اجرا و منبع شِما را دارد؛ آزمون‌ها، ابزارها، مستندات،
کش‌ها و شِمای کامپایل‌شده ارسال نمی‌شوند. اسکریپت آرشیو را بررسی می‌کند، فهرست
فایل‌هایش را کنترل می‌کند و `SHA256SUMS` را می‌نویسد.
