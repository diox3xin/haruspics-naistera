# Установка Harupics MixMedia Bridge

Мост нужен для работы генерации MixMedia с референсами в Harupics. Он устанавливается отдельно на каждый экземпляр SillyTavern. Расширение Harupics само по себе серверный мост не устанавливает.

## Перед началом
1. Обновите Harupics из ветки fusion-2.0-combined.
2. Убедитесь, что SillyTavern запускается без ошибок.
3. Подготовьте личный API-ключ MixMedia. Не отправляйте его друзьям и не вставляйте в установщик: ключ вводится в настройках Harupics отдельно у каждого пользователя.

Серверные плагины выполняются с правами процесса SillyTavern. Устанавливайте плагин, только если доверяете репозиторию. Исходный код: https://github.com/diox3xin/haruspics-naistera/blob/fusion-2.0-combined/server-plugin/harupics-mixmedia/index.js

## Windows (SillyTavern на компьютере)
1. Полностью закройте SillyTavern.
2. Откройте страницу установщика: https://github.com/diox3xin/haruspics-naistera/blob/fusion-2.0-combined/server-plugin/install-windows.ps1
3. Нажмите Raw и сохраните файл как install-windows.ps1, например в Downloads.
4. Откройте PowerShell и перейдите в папку загрузок:
   
   ~~~powershell
   cd "$env:USERPROFILE\Downloads"
   ~~~
5. Запустите установщик:
   
   ~~~powershell
   powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
   ~~~
6. Когда появится запрос, вставьте путь к главной папке SillyTavern. Это папка, внутри которой находятся config.yaml, plugins, public и server.js. Например: C:\SillyTavern.
7. Дождитесь сообщения ГОТОВО! и снова запустите SillyTavern обычным способом, например через Start.bat.

Установщик создаёт резервную копию config.yaml, включает enableServerPlugins: true и скачивает файлы моста. Если путь неверный, он остановится, не меняя настройки.

## Linux / VPS
Подключитесь к VPS по SSH и выполните:

~~~bash
bash <(curl -fsSL https://raw.githubusercontent.com/diox3xin/haruspics-naistera/fusion-2.0-combined/server-plugin/install.sh)
~~~

Установщик ищет SillyTavern в текущей папке, ~/SillyTavern, /root/SillyTavern или /opt/SillyTavern. Если папка находится в другом месте, укажите её явно:

~~~bash
ST_DIR=/путь/к/SillyTavern bash <(curl -fsSL https://raw.githubusercontent.com/diox3xin/haruspics-naistera/fusion-2.0-combined/server-plugin/install.sh)
~~~

Если обнаружена systemd-служба SillyTavern, установщик перезапустит её. Если служба не найдена, он попросит перезапустить SillyTavern вручную.

## После установки
1. Откройте SillyTavern и Harupics.
2. В настройках Harupics укажите свой API-ключ MixMedia.
3. Выберите nano-banana-lite-edit и попробуйте генерацию с референсом.
4. В журнале сервера при успешной загрузке должно появиться: [Harupics MixMedia] server bridge loaded.

Если расширение пишет, что мост не найден:
- убедитесь, что Harupics обновлена именно до fusion-2.0-combined;
- полностью перезапустите SillyTavern;
- проверьте наличие файла plugins/harupics-mixmedia/index.js;
- проверьте, что в config.yaml указано enableServerPlugins: true.

## Важно
- У каждого друга мост устанавливается на его собственный SillyTavern (компьютер или VPS). Не используйте для этого чужой сервер.
- API-ключ MixMedia у каждого свой. Не публикуйте ключи в общих чатах и не добавляйте их в файлы расширения.
- Для удаления остановите SillyTavern, удалите папку plugins/harupics-mixmedia и верните прежнее значение enableServerPlugins в config.yaml, если другие серверные плагины не используют эту настройку.
