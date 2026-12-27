import { lang } from './i18n';

/** English family name, then Russian and Ukrainian. Families that are not listed keep their English name. */
const FAMILIES: Record<string, [string, string]> = {
  'Sicilian Defense': ['Сицилианская защита', 'Сицилійський захист'],
  'Ruy Lopez': ['Испанская партия', 'Іспанська партія'],
  'French Defense': ['Французская защита', 'Французький захист'],
  "Queen's Gambit": ['Ферзевый гамбит', 'Ферзевий гамбіт'],
  'Italian Game': ['Итальянская партия', 'Італійська партія'],
  'English Opening': ['Английское начало', 'Англійський початок'],
  "King's Gambit": ['Королевский гамбит', 'Королівський гамбіт'],
  "King's Indian Defense": ['Староиндийская защита', 'Староіндійський захист'],
  "King's Indian Attack": ['Староиндийское начало', 'Староіндійський початок'],
  'Caro-Kann Defense': ['Защита Каро-Канн', 'Захист Каро-Канн'],
  'Nimzo-Indian Defense': ['Защита Нимцовича', 'Захист Німцовича'],
  "Queen's Pawn Game": ['Дебют ферзевых пешек', 'Дебют ферзевих пішаків'],
  "King's Pawn Game": ['Дебют королевских пешек', 'Дебют королівських пішаків'],
  'Slav Defense': ['Славянская защита', 'Слов’янський захист'],
  'Semi-Slav Defense': ['Полуславянская защита', 'Напівслов’янський захист'],
  'Dutch Defense': ['Голландская защита', 'Голландський захист'],
  'Benoni Defense': ['Защита Бенони', 'Захист Беноні'],
  'Benko Gambit': ['Волжский гамбит', 'Волзький гамбіт'],
  'Grünfeld Defense': ['Защита Грюнфельда', 'Захист Грюнфельда'],
  "Queen's Indian Defense": ['Новоиндийская защита', 'Новоіндійський захист'],
  'Bogo-Indian Defense': ['Защита Боголюбова', 'Захист Боголюбова'],
  'Old Indian Defense': ['Старинная индийская защита', 'Старовинний індійський захист'],
  'Indian Defense': ['Индийская защита', 'Індійський захист'],
  'Alekhine Defense': ['Защита Алехина', 'Захист Алехіна'],
  'Scotch Game': ['Шотландская партия', 'Шотландська партія'],
  "Petrov's Defense": ['Русская партия', 'Захист Петрова'],
  'Four Knights Game': ['Дебют четырёх коней', 'Дебют чотирьох коней'],
  'Three Knights Opening': ['Дебют трёх коней', 'Дебют трьох коней'],
  'Zukertort Opening': ['Дебют Цукерторта', 'Дебют Цукерторта'],
  'Réti Opening': ['Дебют Рети', 'Дебют Реті'],
  'Scandinavian Defense': ['Скандинавская защита', 'Скандинавський захист'],
  'Philidor Defense': ['Защита Филидора', 'Захист Філідора'],
  'Nimzowitsch Defense': ['Дебют Нимцовича', 'Дебют Німцовича'],
  "Bishop's Opening": ['Дебют слона', 'Дебют слона'],
  'Vienna Game': ['Венская партия', 'Віденська партія'],
  'Modern Defense': ['Современная защита', 'Сучасний захист'],
  'Pirc Defense': ['Защита Пирца — Уфимцева', 'Захист Пірца — Уфімцева'],
  'Catalan Opening': ['Каталонское начало', 'Каталонський початок'],
  'Bird Opening': ['Дебют Бёрда', 'Дебют Берда'],
  'Tarrasch Defense': ['Защита Тарраша', 'Захист Тарраша'],
  'Polish Opening': ['Дебют Сокольского', 'Дебют Сокольського'],
  'Blackmar-Diemer Gambit': ['Гамбит Блэкмара — Димера', 'Гамбіт Блекмара — Дімера'],
  'Hungarian Opening': ['Венгерское начало', 'Угорський початок'],
  'Grob Opening': ['Дебют Гроба', 'Дебют Гроба'],
  'Nimzo-Larsen Attack': ['Дебют Ларсена', 'Дебют Ларсена'],
  'Center Game': ['Центральный дебют', 'Центральний дебют'],
  'Danish Gambit': ['Северный гамбит', 'Північний гамбіт'],
  'Latvian Gambit': ['Латышский гамбит', 'Латиський гамбіт'],
  'Englund Gambit': ['Гамбит Энглунда', 'Гамбіт Енглунда'],
  'Ponziani Opening': ['Дебют Понциани', 'Дебют Понціані'],
  'Trompowsky Attack': ['Атака Тромповского', 'Атака Тромповського'],
  'Richter-Veresov Attack': ['Дебют Вересова', 'Дебют Вересова'],
  'London System': ['Лондонская система', 'Лондонська система'],
  'Owen Defense': ['Защита Оуэна', 'Захист Оуена'],
};

const ANSWER: Record<string, [string, string]> = {
  '': ['', ''],
  ' Accepted': [' (принятый)', ' (прийнятий)'],
  ' Declined': [' (отказанный)', ' (відхилений)'],
};

/** The opening in the current language; the variation after the colon stays in English. */
export function openingName(name: string): string {
  if (lang === 'en') return name;
  const [family, ...rest] = name.split(':');
  const [, base, answer = ''] = /^(.*?)( Accepted| Declined)?$/.exec(family)!;
  const known = FAMILIES[base];
  if (!known) return name;
  const i = lang === 'ru' ? 0 : 1;
  return [known[i] + ANSWER[answer][i], ...rest].join(':');
}
