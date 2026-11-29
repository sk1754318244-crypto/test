"""Validate official workbook bytes without modifying/recalculating the workbook."""
import argparse, datetime, hashlib, json, math, pathlib, re, shutil, zipfile
import xml.etree.ElementTree as ET

NS = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
SOURCE_URL = "https://seller.tiktokglobalshop.com/university/essay?knowledge_id=6837847978411778&default_language=zh-CN"

def extract(source, version):
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    # 同版本附件可被官方替换；用内容哈希归档，保留旧原表。
    filename = "tiktok-sea-" + version.replace("-", "") + "-" + digest[:12] + ".xlsx"
    records = []
    with zipfile.ZipFile(source) as archive:
        strings = ["".join(s.itertext()) for s in ET.fromstring(archive.read("xl/sharedStrings.xml"))]
        def cells(index):
            result = {}
            for cell in ET.fromstring(archive.read(f"xl/worksheets/sheet{index}.xml")).findall(".//x:sheetData/x:row/x:c", NS):
                value = cell.find("x:v", NS)
                if value is not None:
                    result[cell.attrib["r"]] = strings[int(value.text)] if cell.attrib.get("t") == "s" else value.text
            return result
        summary = cells(1)
        assert summary["E1"] == "跨境物流成本" and "每10g" in summary["G2"], "不支持的汇总表结构"
        specs = [("SG", "新加坡", "SGD", 7, 14, "Standard"), ("MY", "马来西亚", "MYR", 4, 10, "Standard"),
                 ("VN", "越南", "VND", 6, 6, "Economy"), ("TH", "泰国", "THB", 5, 3, "Standard"), ("PH", "菲律宾", "PHP", 3, 12, "Standard")]
        for market, name, currency, index, row, service in specs:
            sheet = cells(index)
            assert summary[f"A{row}"] == name and summary[f"D{row}"] == currency, market + " 国家或币种不符"
            assert sheet["C3"] == currency and sheet["E9"] == service + "渠道", market + " 子表币种或渠道不符"
            assert "跨境物流成本" in sheet["B6"] and "实重" in sheet["B7"], market + " 计费口径改变"
            first, price, step_price = (float(summary[f"{col}{row}"]) for col in ["E", "F", "G"])
            assert first > 0 and price >= 0 and step_price >= 0
            weights = []
            for key, value in sheet.items():
                if re.fullmatch(r"B\d+", key) and int(key[1:]) >= 10 and re.fullmatch(r"\d+(?:\.\d+)?", value):
                    weights.append((float(value), key[1:]))
            weights.sort()
            assert weights and all(w == (i + 1) * 10 for i, (w, _) in enumerate(weights)), market + " 重量档缺失或重复"
            mismatches = []
            for weight, weight_row in weights:
                expected = price + math.ceil(max(0, weight - first) / 10) * step_price
                actual = float(sheet["C" + weight_row])
                assert math.isfinite(actual) and actual >= 0
                if abs(actual - expected) >= 1e-6:
                    mismatches.append({"weight_g": weight, "summary_formula_amount": round(expected, 6), "country_sheet_amount": round(actual, 6), "cell": name + "!C" + weight_row})
            effective = (datetime.datetime(1899, 12, 30) + datetime.timedelta(days=float(sheet["C2"]))).date().isoformat()
            record = dict(market=market, currency=currency, service=service, first_weight_g=first, first_price=price, step_g=10,
                          step_price=step_price, max_weight_g=weights[-1][0], sheet_effective_date=effective,
                          source_sheet=f"价卡!E{row}:G{row} / {name}!B{weights[0][1]}:C{weights[-1][1]}",
                          verification_status="conflict" if mismatches else "verified", version=version, source_url=SOURCE_URL,
                          source_file="reference-sources/" + filename, sha256=digest, route="中国大陆直邮 → " + name + "全境",
                          checked_at=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                          note="头程对应官方原表跨境物流成本，按实重、每10g进位；不含尾程、关税及其他商家支出，原表注明不含SST。特殊品类、超规品及短期价格测试须核对实际账单。")
            if mismatches:
                record.update(conflict="官方汇总公式与逐重明细不一致，暂停自动报价。", conflict_examples=mismatches[:3])
            records.append(record)
    return records

if __name__ == "__main__":
    parser = argparse.ArgumentParser(); parser.add_argument("source"); parser.add_argument("--version"); parser.add_argument("--extract-json", action="store_true"); args = parser.parse_args()
    source = pathlib.Path(args.source).resolve()
    digits = re.search(r"(20\d{6})", source.stem)
    version = args.version or (datetime.datetime.strptime(digits[1], "%Y%m%d").date().isoformat() if digits else None)
    assert version and datetime.date.fromisoformat(version).isoformat() == version, "缺少可验证的文件版本日期"
    records = extract(source, version)
    if args.extract_json:
        print(json.dumps(records, ensure_ascii=False)); raise SystemExit(0)
    root = pathlib.Path(__file__).resolve().parent.parent
    for folder in [root / "assets", root / "output/rankings"]:
        dest = folder / records[0]["source_file"]; dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists(): assert dest.read_bytes() == source.read_bytes(), "原始文件哈希冲突"
        else: shutil.copy2(source, dest)
    for record in records:
        (root / ("data/" + record["market"].lower() + "-freight-rate.json")).write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n")
        print(record["market"] + ": " + record["verification_status"])
