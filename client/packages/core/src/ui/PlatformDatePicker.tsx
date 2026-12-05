import { DatePicker } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import utc from "dayjs/plugin/utc";
import customParseFormat from "dayjs/plugin/customParseFormat";
import dayjsGenerateConfig from "rc-picker/es/generate/dayjs";
import { platformWall, wallFromString } from "../time";

dayjs.extend(utc);
dayjs.extend(customParseFormat);

const LOCALE_MAP: Record<string, string> = {
  zh_CN: "zh-cn",
  zh_HK: "zh-hk",
  zh_TW: "zh-tw",
  en_US: "en",
  en_GB: "en-gb",
};

function parseLocale(locale: string) {
  return LOCALE_MAP[locale] ?? locale.split("_")[0];
}

/**
 * 基于平台真实时区与真实时钟的 DatePicker / RangePicker：
 * - 日历里高亮的"今天"和点击"此刻"全部取 platformWall()（来自平台时钟与机构时区，不看电脑时间）；
 * - 固定日期、手动输入解析全部用 dayjs.utc（纯 UTC 墙钟，完全不受电脑时区与电脑夏令时影响）；
 * - 输出的 Dayjs 对象用 .format("YYYY-MM-DD HH:mm:ss") 直接发平台，或用 wallToUtc(d) 转成真实 UTC 毫秒。
 */
const platformGenerateConfig: typeof dayjsGenerateConfig = {
  ...dayjsGenerateConfig,
  getNow: () => platformWall(),
  getFixedDate: (str) => wallFromString(str),
  locale: {
    ...dayjsGenerateConfig.locale,
    parse: (locale, text, formats) => {
      const localeStr = parseLocale(locale);
      for (const format of formats) {
        if (format.includes("wo") || format.includes("Wo")) {
          const [year, weekStr] = text.split("-");
          const firstWeek = dayjs.utc(year, "YYYY").startOf("year").locale(localeStr);
          for (let j = 0; j <= 52; j += 1) {
            const nextWeek = firstWeek.add(j, "week");
            if (nextWeek.format("Wo") === weekStr) return nextWeek;
          }
          return null;
        }
        const date = dayjs.utc(text, format, true).locale(localeStr);
        if (date.isValid()) return date;
      }
      return null;
    },
  },
};

export const PlatformDatePicker = DatePicker.generatePicker<Dayjs>(platformGenerateConfig);
