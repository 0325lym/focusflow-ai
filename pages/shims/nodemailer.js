'use strict';
// 瀏覽器展示版不寄出真正的信件（信件一律寫入開發信箱 /dev/mail）
module.exports = {
  createTransport: () => ({
    sendMail: async () => { throw new Error('瀏覽器展示版無法寄送 SMTP 信件'); },
    verify: async () => false,
  }),
};
