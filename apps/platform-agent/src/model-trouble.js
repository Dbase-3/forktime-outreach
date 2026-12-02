"use strict";

// What the call says, word for word, when the call model doesn't answer (review 2026-12-02: a model
// error or timeout, 15 s + one retry, left the caller in ~30 s of silence). Fixed lines, since the model
// is the thing that failed, in each language an agent can speak (packages/core/src/languages.ts), with
// no gendered forms (the voice may be either).

const LINES = {
  English: { moment: "Sorry, one moment please.", goodbye: "Sorry, I'm having a technical problem on my side, so I have to end the call here. Goodbye." },
  Spanish: { moment: "Perdón, un momento, por favor.", goodbye: "Perdón, tengo un problema técnico y tengo que terminar la llamada aquí. Adiós." },
  French: { moment: "Pardon, un instant, s'il vous plaît.", goodbye: "Excusez-moi, j'ai un problème technique et je dois mettre fin à l'appel. Au revoir." },
  German: { moment: "Entschuldigung, einen Moment bitte.", goodbye: "Entschuldigung, ich habe ein technisches Problem und muss das Gespräch hier beenden. Auf Wiederhören." },
  Italian: { moment: "Mi scusi, un momento per favore.", goodbye: "Mi scusi, ho un problema tecnico e devo chiudere la chiamata qui. Arrivederci." },
  Portuguese: { moment: "Desculpe, um momento, por favor.", goodbye: "Desculpe, estou com um problema técnico e preciso encerrar a chamada aqui. Até logo." },
  Danish: { moment: "Undskyld, et øjeblik.", goodbye: "Undskyld, jeg har et teknisk problem og må afslutte opkaldet her. Farvel." },
  Hindi: { moment: "माफ़ कीजिए, एक पल रुकिए।", goodbye: "माफ़ कीजिए, मेरी तरफ़ तकनीकी समस्या है, इसलिए कॉल यहीं ख़त्म करनी होगी। नमस्ते।" },
  Urdu: { moment: "معاف کیجیے، ایک لمحہ رکیے۔", goodbye: "معاف کیجیے، میری طرف تکنیکی مسئلہ ہے، اس لیے کال یہیں ختم کرنی ہوگی۔ خدا حافظ۔" },
  Arabic: { moment: "عذرًا، لحظة من فضلك.", goodbye: "عذرًا، لديّ مشكلة تقنية وعليّ إنهاء المكالمة الآن. مع السلامة." },
  Persian: { moment: "ببخشید، یک لحظه لطفاً.", goodbye: "ببخشید، مشکل فنی پیش آمده و باید تماس را همین‌جا تمام کنم. خداحافظ." },
  Mandarin: { moment: "抱歉，请稍等。", goodbye: "抱歉，我这边出现了技术问题，只能先结束通话了。再见。" },
};

/** The fixed lines in `language`, English when it has none. Pure. */
const troubleLines = (language) => LINES[language] || LINES.English;

module.exports = { troubleLines, TROUBLE_LINES: LINES };
