/**
 * Pure TypeScript Lawrence Philips Double Metaphone implementation.
 * Mirrored 1-to-1 from `factory/src/crossed_wires/scoring/metaphone.py`.
 */

const VOWELS = new Set(["A", "E", "I", "O", "U", "Y"]);

function isVowel(ch: string): boolean {
  return VOWELS.has(ch);
}

function isSlavoGermanic(word: string): boolean {
  return (
    word.includes("W") ||
    word.includes("K") ||
    word.includes("CZ") ||
    word.includes("WITZ")
  );
}

function stringAt(word: string, start: number, length: number, ...targets: string[]): boolean {
  if (start < 0) return false;
  const sub = word.slice(start, start + length);
  return targets.includes(sub);
}

export function doubleMetaphone(text: string): [string, string] {
  const cleaned = text.toUpperCase().replace(/[^A-Z]/g, "");
  if (!cleaned) return ["", ""];

  const length = cleaned.length;
  const last = length - 1;
  const padded = cleaned + "     ";
  let current = 0;
  const primary: string[] = [];
  const secondary: string[] = [];
  const slavoGermanic = isSlavoGermanic(cleaned);

  const add = (prim: string, sec?: string): void => {
    primary.push(prim);
    secondary.push(sec === undefined ? prim : sec);
  };

  if (stringAt(padded, 0, 2, "GN", "KN", "PN", "WR", "PS")) {
    current += 1;
  }

  if (padded.charAt(0) === "X") {
    add("S");
    current += 1;
  }

  while (primary.join("").length < 4 || secondary.join("").length < 4) {
    if (current >= length) break;

    const ch = padded.charAt(current);

    if (isVowel(ch)) {
      if (current === 0) add("A");
      current += 1;
    } else if (ch === "B") {
      add("P");
      current += padded.charAt(current + 1) === "B" ? 2 : 1;
    } else if (ch === "C") {
      if (
        current > 1 &&
        !isVowel(padded.charAt(current - 2)) &&
        stringAt(padded, current - 1, 3, "ACH") &&
        padded.charAt(current + 2) !== "I" &&
        (padded.charAt(current + 2) !== "E" ||
          stringAt(padded, current - 2, 6, "BACHER", "MACHER"))
      ) {
        add("K");
        current += 2;
      } else if (current === 0 && stringAt(padded, current, 6, "CAESAR")) {
        add("S");
        current += 2;
      } else if (stringAt(padded, current, 4, "CHIA")) {
        add("K");
        current += 2;
      } else if (stringAt(padded, current, 2, "CH")) {
        if (current > 0 && stringAt(padded, current, 4, "CHAE")) {
          add("K", "X");
          current += 2;
        } else if (
          current === 0 &&
          (stringAt(padded, current + 1, 5, "HARAC", "HARIS") ||
            stringAt(padded, current + 1, 3, "HOR", "HYM", "HIA", "HEM")) &&
          !stringAt(padded, 0, 5, "CHORE")
        ) {
          add("K");
          current += 2;
        } else if (
          stringAt(padded, 0, 4, "VAN ", "VON ") ||
          stringAt(padded, 0, 3, "SCH") ||
          stringAt(padded, current - 2, 6, "ORCHES", "ARCHIT", "ORCHID") ||
          stringAt(padded, current + 2, 1, "T", "S") ||
          ((current === 0 || stringAt(padded, current - 1, 1, "A", "O", "U", "E")) &&
            stringAt(
              padded,
              current + 2,
              1,
              "L",
              "R",
              "N",
              "M",
              "B",
              "H",
              "F",
              "V",
              "W",
              " "
            ))
        ) {
          add("K");
          current += 2;
        } else {
          if (current > 0) {
            if (stringAt(padded, 0, 2, "MC")) {
              add("K");
            } else {
              add("X", "K");
            }
          } else {
            add("X");
          }
          current += 2;
        }
      } else if (
        stringAt(padded, current, 2, "CZ") &&
        !stringAt(padded, current - 2, 4, "WICZ")
      ) {
        add("S", "X");
        current += 2;
      } else if (stringAt(padded, current + 1, 3, "CIA")) {
        add("X");
        current += 3;
      } else if (
        stringAt(padded, current, 2, "CC") &&
        !(current === 1 && padded.charAt(0) === "M")
      ) {
        if (
          stringAt(padded, current + 2, 1, "I", "E", "H") &&
          !stringAt(padded, current + 2, 2, "HU")
        ) {
          if (
            (current === 1 && padded.charAt(current - 1) === "A") ||
            stringAt(padded, current - 1, 5, "UCCEE", "UCCES")
          ) {
            add("KS");
          } else {
            add("X");
          }
          current += 3;
        } else {
          add("K");
          current += 2;
        }
      } else if (stringAt(padded, current, 2, "CK", "CG", "CQ")) {
        add("K");
        current += 2;
      } else if (stringAt(padded, current, 2, "CI", "CE", "CY")) {
        if (stringAt(padded, current, 3, "CIO", "CIE", "CIA")) {
          add("S", "X");
        } else {
          add("S");
        }
        current += 2;
      } else {
        add("K");
        if (stringAt(padded, current + 1, 2, " C", " Q", " G")) {
          current += 3;
        } else if (
          stringAt(padded, current + 1, 1, "C", "K", "Q") &&
          !stringAt(padded, current + 1, 2, "CE", "CI")
        ) {
          current += 2;
        } else {
          current += 1;
        }
      }
    } else if (ch === "D") {
      if (stringAt(padded, current, 2, "DG")) {
        if (stringAt(padded, current + 2, 1, "I", "E", "Y")) {
          add("J");
          current += 3;
        } else {
          add("TK");
          current += 2;
        }
      } else if (stringAt(padded, current, 2, "DT", "DD")) {
        add("T");
        current += 2;
      } else {
        add("T");
        current += 1;
      }
    } else if (ch === "F") {
      add("F");
      current += padded.charAt(current + 1) === "F" ? 2 : 1;
    } else if (ch === "G") {
      if (padded.charAt(current + 1) === "H") {
        if (current > 0 && !isVowel(padded.charAt(current - 1))) {
          add("K");
          current += 2;
        } else if (current === 0) {
          if (padded.charAt(current + 2) === "I") {
            add("J");
          } else {
            add("K");
          }
          current += 2;
        } else if (
          (current > 1 && stringAt(padded, current - 2, 1, "B", "H", "D")) ||
          (current > 2 && stringAt(padded, current - 3, 1, "B", "H", "D")) ||
          (current > 3 && stringAt(padded, current - 4, 1, "B", "H"))
        ) {
          current += 2;
        } else {
          if (
            current > 2 &&
            padded.charAt(current - 1) === "U" &&
            stringAt(padded, current - 3, 1, "C", "G", "L", "R", "T")
          ) {
            add("F");
          } else if (current > 0 && padded.charAt(current - 1) !== "I") {
            add("K");
          }
          current += 2;
        }
      } else if (padded.charAt(current + 1) === "N") {
        if (current === 1 && isVowel(padded.charAt(0)) && !slavoGermanic) {
          add("KN", "N");
        } else if (
          !stringAt(padded, current + 2, 2, "EY") &&
          padded.charAt(current + 1) !== "Y" &&
          !slavoGermanic
        ) {
          add("N", "KN");
        } else {
          add("KN");
        }
        current += 2;
      } else if (stringAt(padded, current + 1, 2, "LI") && !slavoGermanic) {
        add("KL", "L");
        current += 2;
      } else if (
        current === 0 &&
        (padded.charAt(current + 1) === "Y" ||
          stringAt(
            padded,
            current + 1,
            2,
            "ES",
            "EP",
            "EB",
            "EL",
            "EY",
            "IB",
            "IL",
            "IN",
            "IE",
            "EI",
            "ER"
          ))
      ) {
        add("K", "J");
        current += 2;
      } else if (
        (stringAt(padded, current + 1, 2, "ER") || padded.charAt(current + 1) === "Y") &&
        !stringAt(padded, 0, 6, "DANGER", "RANGER", "MANGER") &&
        !stringAt(padded, current - 1, 1, "E", "I") &&
        !stringAt(padded, current - 1, 3, "RGY", "OGY")
      ) {
        add("K", "J");
        current += 2;
      } else if (
        stringAt(padded, current + 1, 1, "E", "I", "Y") ||
        stringAt(padded, current - 1, 4, "AGGI", "OGGI")
      ) {
        if (
          stringAt(padded, 0, 4, "VAN ", "VON ") ||
          stringAt(padded, 0, 3, "SCH") ||
          stringAt(padded, current + 1, 2, "ET")
        ) {
          add("K");
        } else if (stringAt(padded, current + 1, 4, "IER ")) {
          add("J");
        } else {
          add("J", "K");
        }
        current += 2;
      } else {
        add("K");
        current += padded.charAt(current + 1) === "G" ? 2 : 1;
      }
    } else if (ch === "H") {
      if (
        (current === 0 || isVowel(padded.charAt(current - 1))) &&
        isVowel(padded.charAt(current + 1))
      ) {
        add("H");
        current += 2;
      } else {
        current += 1;
      }
    } else if (ch === "J") {
      if (stringAt(padded, current, 4, "JOSE") || stringAt(padded, 0, 4, "SAN ")) {
        if (
          (current === 0 && padded.charAt(current + 4) === " ") ||
          stringAt(padded, 0, 4, "SAN ")
        ) {
          add("H");
        } else {
          add("J", "H");
        }
        current += 1;
      } else {
        if (current === 0 && !stringAt(padded, current, 4, "JOSE")) {
          add("J", "A");
        } else if (
          isVowel(padded.charAt(current - 1)) &&
          !slavoGermanic &&
          (padded.charAt(current + 1) === "A" || padded.charAt(current + 1) === "O")
        ) {
          add("J", "H");
        } else if (current === last) {
          add("J", "");
        } else if (
          !stringAt(padded, current + 1, 1, "L", "T", "K", "S", "N", "M", "B", "Z") &&
          !stringAt(padded, current - 1, 1, "S", "K", "L")
        ) {
          add("J");
        }
        current += padded.charAt(current + 1) === "J" ? 2 : 1;
      }
    } else if (ch === "K") {
      add("K");
      current += padded.charAt(current + 1) === "K" ? 2 : 1;
    } else if (ch === "L") {
      if (padded.charAt(current + 1) === "L") {
        if (
          (current === length - 3 &&
            stringAt(padded, current - 1, 4, "ILLO", "ILLA", "ALLE")) ||
          ((stringAt(padded, last - 1, 2, "AS", "OS") ||
            stringAt(padded, last, 1, "A", "O")) &&
            stringAt(padded, current - 1, 4, "ALLE"))
        ) {
          add("L", "");
          current += 2;
        } else {
          add("L");
          current += 2;
        }
      } else {
        add("L");
        current += 1;
      }
    } else if (ch === "M") {
      add("M");
      if (
        (stringAt(padded, current - 1, 3, "UMB") &&
          (current + 1 === last || stringAt(padded, current + 2, 2, "ER"))) ||
        padded.charAt(current + 1) === "M"
      ) {
        current += 2;
      } else {
        current += 1;
      }
    } else if (ch === "N") {
      add("N");
      current += padded.charAt(current + 1) === "N" ? 2 : 1;
    } else if (ch === "P") {
      if (padded.charAt(current + 1) === "H") {
        add("F");
        current += 2;
      } else {
        add("P");
        current += stringAt(padded, current + 1, 1, "P", "B") ? 2 : 1;
      }
    } else if (ch === "Q") {
      add("K");
      current += padded.charAt(current + 1) === "Q" ? 2 : 1;
    } else if (ch === "R") {
      if (
        current === last &&
        !slavoGermanic &&
        stringAt(padded, current - 2, 2, "IE") &&
        !stringAt(padded, current - 4, 2, "ME", "MA")
      ) {
        add("", "R");
      } else {
        add("R");
      }
      current += padded.charAt(current + 1) === "R" ? 2 : 1;
    } else if (ch === "S") {
      if (stringAt(padded, current - 1, 3, "ISL", "YSL")) {
        current += 1;
      } else if (current === 0 && stringAt(padded, current, 5, "SUGAR")) {
        add("X", "S");
        current += 1;
      } else if (stringAt(padded, current, 2, "SH")) {
        if (stringAt(padded, current + 1, 4, "HEIM", "HOEK", "HOLM", "HOLZ")) {
          add("S");
        } else {
          add("X");
        }
        current += 2;
      } else if (
        stringAt(padded, current, 3, "SIO", "SIA") ||
        stringAt(padded, current, 4, "SIAN")
      ) {
        if (!slavoGermanic) {
          add("S", "X");
        } else {
          add("S");
        }
        current += 3;
      } else if (
        (current === 0 && stringAt(padded, current + 1, 1, "M", "N", "L", "W")) ||
        stringAt(padded, current + 1, 1, "Z")
      ) {
        add("S", "X");
        current += padded.charAt(current + 1) === "Z" ? 2 : 1;
      } else if (stringAt(padded, current, 2, "SC")) {
        if (padded.charAt(current + 2) === "H") {
          if (stringAt(padded, current + 3, 2, "OO", "ER", "EN", "UY", "ED", "EM")) {
            if (stringAt(padded, current + 3, 2, "ER", "EN")) {
              add("X", "SK");
            } else {
              add("SK");
            }
          } else {
            if (current === 0 && !isVowel(padded.charAt(3)) && padded.charAt(3) !== "W") {
              add("X", "S");
            } else {
              add("X");
            }
          }
          current += 3;
        } else if (stringAt(padded, current + 2, 1, "I", "E", "Y")) {
          add("S");
          current += 3;
        } else {
          add("SK");
          current += 3;
        }
      } else {
        if (current === last && stringAt(padded, current - 2, 2, "AI", "OI")) {
          add("", "S");
        } else {
          add("S");
        }
        current += stringAt(padded, current + 1, 1, "S", "Z") ? 2 : 1;
      }
    } else if (ch === "T") {
      if (
        stringAt(padded, current, 4, "TION") ||
        stringAt(padded, current, 3, "TIA", "TCH")
      ) {
        add("X");
        current += 3;
      } else if (
        stringAt(padded, current, 2, "TH") ||
        stringAt(padded, current, 3, "TTH")
      ) {
        if (
          stringAt(padded, current + 2, 2, "OM", "AM") ||
          stringAt(padded, 0, 4, "VAN ", "VON ") ||
          stringAt(padded, 0, 3, "SCH")
        ) {
          add("T");
        } else {
          add("0", "T");
        }
        current += 2;
      } else {
        add("T");
        current += stringAt(padded, current + 1, 1, "T", "D") ? 2 : 1;
      }
    } else if (ch === "V") {
      add("F");
      current += padded.charAt(current + 1) === "V" ? 2 : 1;
    } else if (ch === "W") {
      if (stringAt(padded, current, 2, "WR")) {
        add("R");
        current += 2;
      } else if (
        current === 0 &&
        (isVowel(padded.charAt(current + 1)) || stringAt(padded, current, 2, "WH"))
      ) {
        if (isVowel(padded.charAt(current + 1))) {
          add("A", "F");
        } else {
          add("A");
        }
        current += 1;
      } else if (
        (current === last && isVowel(padded.charAt(current - 1))) ||
        stringAt(padded, current - 1, 5, "EWSKI", "EWSKY", "OWSKI", "OWSKY") ||
        stringAt(padded, 0, 3, "SCH")
      ) {
        add("", "F");
        current += 1;
      } else if (stringAt(padded, current, 4, "WICZ", "WITZ")) {
        add("TS", "FX");
        current += 4;
      } else {
        current += 1;
      }
    } else if (ch === "X") {
      if (
        !(
          current === last &&
          (stringAt(padded, current - 3, 3, "IAU", "EAU") ||
            stringAt(padded, current - 2, 2, "AU", "OU"))
        )
      ) {
        add("KS");
      }
      current += stringAt(padded, current + 1, 1, "C", "X") ? 2 : 1;
    } else if (ch === "Z") {
      if (padded.charAt(current + 1) === "H") {
        add("J");
        current += 2;
      } else {
        if (
          stringAt(padded, current + 1, 2, "ZO", "ZI", "ZA") ||
          (slavoGermanic && current > 0 && padded.charAt(current - 1) !== "T")
        ) {
          add("S", "TS");
        } else {
          add("S");
        }
        current += padded.charAt(current + 1) === "Z" ? 2 : 1;
      }
    } else {
      current += 1;
    }
  }

  return [primary.join("").slice(0, 4), secondary.join("").slice(0, 4)];
}
