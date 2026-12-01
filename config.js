// ============================================================
//  CONFIGURACIÓN DE LA ACTIVIDAD  (el profesorado solo edita esto)
// ============================================================
window.CONFIG = {
  // 1) URL de la aplicación web de Apps Script (termina en /exec).
  //    Mientras contenga "PEGA_AQUI" la página funciona en MODO PRUEBA (no envía nada).
  SCRIPT_URL: "https://script.google.com/a/macros/g.educaand.es/s/AKfycbzvs6oQxhmZjQTvF-zlCRQeJ_gTTnnRNfYFHhcdMGvwNu04iVRNs7v6M2I5X13AjFMz/exec,

  // 2) Grupos que aparecerán en el desplegable.
  GROUPS: ["3º A", "3º B", "3º C", "3º D"],

  // 3) Duración máxima de cada grabación (segundos).
  MAX_SECONDS: 90,

  // 4) Para usar solo algunas preguntas, lista sus números (ej.: [1,2,3,6,10]). Vacío [] = todas (32).
  ONLY_QUESTIONS: [],

  // 5) true = el alumno puede escuchar la respuesta modelo SOLO después de enviar la suya.
  SHOW_MODEL_AFTER_SEND: true
};
