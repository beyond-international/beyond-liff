// 公開されても問題のない値だけ置く（秘密情報は Supabase の秘密情報に置く）
// 2026-12-09：本番と開発用を、開いている URL で切り替える（同じファイルを 2 つのリポジトリに送る。運営の画面 admin/config.js と同じ形）
//   本番    … https://beyond-international.github.io/beyond-liff/
//   開発用  … https://beyond-international.github.io/beyond-liff-dev/ と、手元の localhost
(function () {
  var local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  var isDev = local || location.pathname.indexOf('/beyond-liff-dev/') === 0;
  var DEV = {
    // LIFF「beyond-dev」（蒲澤の開発用のプロバイダー）。エンドポイントは …/beyond-liff-dev/
    liffId: '2011635422-YUCoskrr',
    // API（Supabase の Edge Function。開発用プロジェクト beyond-dev）
    edgeApiUrl: 'https://acmshulzlasrflbjsnhw.supabase.co/functions/v1/api',
    schoolName: 'ビヨンド',
    envLabel: '開発用',   // これがあると、画面の上に「開発用（練習用）」の帯が出る（app.js）
  };
  var PROD = {
    // LIFF「Beyond レッスン予約」（プロバイダー Beyond International の LINE ログインのチャネル 2013082677。2026-12-09 作成）
    liffId: '2013082677-1kOMULv8',
    // API（本番プロジェクト beyond-prod）
    edgeApiUrl: 'https://kuglcfwyvpksmczbeuyb.supabase.co/functions/v1/api',
    schoolName: 'ビヨンド',
    envLabel: '',
  };
  window.BEYOND_CONFIG = isDev ? DEV : PROD;
})();
