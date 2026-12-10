# تست ۱۰ کاربر همزمان، تاخیر و jitter

## ۱. تست‌های واحد Go (روی سرور)
    go build ./... && go test ./... -run . -v
- `TestTenUsersAudioVideoSFU`: ۱۰ کاربر با صدا و تصویر، رد شدن نفر یازدهم (`room_full`)
- برای تشخیص race: روی لینوکس `CGO_ENABLED=1 go test -race ./...` (نیاز به gcc). روی ویندوز بدون CGO کار نمی‌کند.
- پیام‌های `IGNORED server offer` / `connection closed` هنگام بستن تست بی‌خطرند (کلاینت‌های تست همزمان بسته می‌شوند).
- `extra_test.go`: gzip و ETag فایل‌های استاتیک، بررسی Origin، منطق کاهش کیفیت

## ۲. تست بار با ۱۰ مرورگر واقعی
    cd loadtest && npm install && npm run setup && cd ..
    node loadtest/browser-load.js --url https://IP_یا_دامنه --users 10 --duration 120
(با گواهی خودامضا هم کار می‌کند). گزارش هر کاربر: تعداد استریم صدا/تصویر دریافتی (باید ۹/۹ باشد)،
RTT، jitter صدا، تاخیر jitter-buffer، درصد افت بسته، fps و تعداد freeze. آستانه‌ها با `--max-rtt` و
مشابه آن قابل تغییرند. هر ۱۰ مرورگر روی یک ماشین CPU زیادی می‌گیرد؛ برای نتیجه دقیق‌تر ماشین قوی
یا چند ماشین را به‌کار ببرید.

## ۳. اینترنت ضعیف
روی سرور (root):

    ./loadtest/netem.sh eth0 mobile   # یا weak / awful
    node loadtest/browser-load.js --url https://IP --users 10 --duration 180 --max-loss 8 --max-rtt 600
    ./loadtest/netem.sh eth0 off

انتظار: در حالت weak/awful باید پله‌های کاهش کیفیت فعال شوند (رزولوشن و بیت‌ریت کم شود)
و صدا بدون قطعی بماند. اگر freeze زیاد بود، سطح‌ها را در `CAM_LEVELS` داخل `app.js` تندتر کنید.
