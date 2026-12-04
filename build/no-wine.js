'use strict';
// Dipakai hanya saat membangun dari Linux/macOS: ambil uninstaller dari stub installer dengan pembaca JS bawaan
// electron-builder, sehingga Wine tidak diperlukan. Di Windows tidak perlu (jangan dipakai).
const m = require('app-builder-lib/out/util/macosVersion');
m.isMacOsCatalina = () => true;
