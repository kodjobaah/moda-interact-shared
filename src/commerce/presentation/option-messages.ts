import type { ModaSupportedLanguageTag } from "../../internationalization.js";
// Full locale coverage mirrors the recommendation catalogue. Labels describe
// supplied facts only; they never assert stock or infer unnamed option values.
const labels: Record<
  ModaSupportedLanguageTag,
  readonly [string, string, string]
> = {
  "zh-Hans": ["选项详情不可用。", "选项列表不完整。", "所选选项"],
  "zh-Hant": ["選項詳情無法取得。", "選項清單不完整。", "所選選項"],
  cs: [
    "Podrobnosti možností nejsou dostupné.",
    "Seznam možností není úplný.",
    "Vybrané možnosti",
  ],
  da: [
    "Oplysninger om valgmuligheder er ikke tilgængelige.",
    "Listen over valgmuligheder er ufuldstændig.",
    "Valgte muligheder",
  ],
  nl: [
    "Optiedetails zijn niet beschikbaar.",
    "De optielijst is onvolledig.",
    "Geselecteerde opties",
  ],
  en: [
    "Option details are unavailable.",
    "The option list is incomplete.",
    "Selected options",
  ],
  fi: [
    "Vaihtoehtojen tiedot eivät ole saatavilla.",
    "Vaihtoehtoluettelo on puutteellinen.",
    "Valitut vaihtoehdot",
  ],
  fr: [
    "Les détails des options sont indisponibles.",
    "La liste des options est incomplète.",
    "Options sélectionnées",
  ],
  de: [
    "Optionsdetails sind nicht verfügbar.",
    "Die Optionsliste ist unvollständig.",
    "Ausgewählte Optionen",
  ],
  it: [
    "I dettagli delle opzioni non sono disponibili.",
    "L’elenco delle opzioni è incompleto.",
    "Opzioni selezionate",
  ],
  ja: [
    "オプションの詳細は確認できません。",
    "オプション一覧は完全ではありません。",
    "選択したオプション",
  ],
  ko: [
    "옵션 세부 정보를 확인할 수 없습니다.",
    "옵션 목록이 완전하지 않습니다.",
    "선택한 옵션",
  ],
  nb: [
    "Alternativdetaljer er ikke tilgjengelige.",
    "Listen over alternativer er ufullstendig.",
    "Valgte alternativer",
  ],
  pl: [
    "Szczegóły opcji są niedostępne.",
    "Lista opcji jest niepełna.",
    "Wybrane opcje",
  ],
  "pt-BR": [
    "Os detalhes das opções estão indisponíveis.",
    "A lista de opções está incompleta.",
    "Opções selecionadas",
  ],
  "pt-PT": [
    "Os detalhes das opções estão indisponíveis.",
    "A lista de opções está incompleta.",
    "Opções selecionadas",
  ],
  es: [
    "Los detalles de las opciones no están disponibles.",
    "La lista de opciones está incompleta.",
    "Opciones seleccionadas",
  ],
  sv: [
    "Alternativinformation är inte tillgänglig.",
    "Listan över alternativ är ofullständig.",
    "Valda alternativ",
  ],
  th: [
    "ไม่มีรายละเอียดตัวเลือก",
    "รายการตัวเลือกไม่ครบถ้วน",
    "ตัวเลือกที่เลือก",
  ],
  tr: [
    "Seçenek ayrıntıları mevcut değil.",
    "Seçenek listesi eksik.",
    "Seçilen seçenekler",
  ],
};
export const productOptionMessages = Object.freeze(labels);
