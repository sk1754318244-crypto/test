"""Read-only extraction of the downloaded official workbook, preserving the source file."""
import datetime, hashlib, json, math, pathlib, shutil, sys, zipfile
import xml.etree.ElementTree as ET

source = pathlib.Path(sys.argv[1]).resolve()
root = pathlib.Path(__file__).resolve().parent.parent
ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
with zipfile.ZipFile(source) as archive:
    strings = ["".join(s.itertext()) for s in ET.fromstring(archive.read("xl/sharedStrings.xml"))]
    def cells(path):
        result = {}
        for cell in ET.fromstring(archive.read(path)).findall(".//x:sheetData/x:row/x:c", ns):
            value = cell.find("x:v", ns)
            if value is not None:
                result[cell.attrib["r"]] = strings[int(value.text)] if cell.attrib.get("t") == "s" else value.text
        return result
    summary = cells("xl/worksheets/sheet1.xml")
    assert summary["A14"] == "新加坡" and summary["D14"] == "SGD" and summary["C14"] == "Standard"
    assert "每10g" in summary["G2"] and summary["E1"] == "跨境物流成本"
    # 使用国家子表的币种和完整重量序列核对，不能沿用合并单元格中的错误/空白币种。
    specs = [("SG", "新加坡", "SGD", 7, 14, "Standard"), ("MY", "马来西亚", "MYR", 4, 10, "Standard"),
             ("VN", "越南", "VND", 6, 6, "Economy"), ("TH", "泰国", "THB", 5, 3, "Standard"),
             ("PH", "菲律宾", "PHP", 3, 12, "Standard")]
    extracted = []
    for market, name, currency, sheet_index, summary_row, service in specs:
        sheet = cells(f"xl/worksheets/sheet{sheet_index}.xml")
        assert summary[f"A{summary_row}"] == name and summary[f"D{summary_row}"] == currency
        assert sheet["C3"] == currency and sheet["E9"] == service + "渠道"
        assert "跨境物流成本" in sheet["B6"] and "实重" in sheet["B7"]
        first, price, step_price = (float(summary[f"{column}{summary_row}"]) for column in ["E", "F", "G"])
        weights = sorted((float(value), key[1:]) for key, value in sheet.items()
                         if key.startswith("B") and key[1:].isdigit() and int(key[1:]) >= 10 and value.replace(".", "", 1).isdigit())
        assert weights and weights[0][0] == 10 and all(weight == (index + 1) * 10 for index, (weight, _) in enumerate(weights))
        mismatches = []
        for weight, row in weights:
            expected = price + math.ceil(max(0, weight - first) / 10) * step_price
            actual = float(sheet["C" + row])
            if abs(actual - expected) >= 1e-6:
                mismatches.append({"weight_g": weight, "summary_formula_amount": round(expected, 6), "country_sheet_amount": round(actual, 6), "cell": name + "!C" + row})
        assert not mismatches or market == "MY", f"{market} 的子表与价卡公式不一致，停止导入"
        effective = (datetime.datetime(1899, 12, 30) + datetime.timedelta(days=float(sheet["C2"]))).date().isoformat()
        extracted.append(dict(market=market, name=name, currency=currency, service=service, first_weight_g=first,
                              first_price=price, step_g=10, step_price=step_price, max_weight_g=weights[-1][0],
                              sheet_effective_date=effective, source_sheet=f"价卡!E{summary_row}:G{summary_row} / {name}!B{weights[0][1]}:C{weights[-1][1]}",
                              verification_status="conflict" if mismatches else "verified",
                              **({"conflict": "汇总表每10g续重公式与国家子表逐重金额不一致，核实前暂停报价。", "conflict_examples": mismatches[:3]} if mismatches else {})))
version = source.stem[-8:]
assert len(version) == 8 and version.isdigit()
version_date = datetime.datetime.strptime(version, "%Y%m%d").date().isoformat()
target = root / "output/rankings/reference-sources" / ("tiktok-sea-" + version + ".xlsx")
target.parent.mkdir(parents=True, exist_ok=True)
if target.exists() and target.read_bytes() != source.read_bytes():
    raise ValueError("同版本来源文件不同，拒绝覆盖")
if not target.exists():
    shutil.copy2(source, target)
# 原始文件随网站提供受登录保护的下载，不改动任何单元格。
asset = root / "assets/reference-sources" / target.name
asset.parent.mkdir(parents=True, exist_ok=True)
if asset.exists() and asset.read_bytes() != source.read_bytes():
    raise ValueError("归档原始文件已存在且内容不同，拒绝覆盖")
if not asset.exists():
    shutil.copy2(source, asset)
(root / "data").mkdir(exist_ok=True)
for record in extracted:
    name = record.pop("name")
    card = {**record, "version": version_date,
            "source_url": "https://seller.tiktokglobalshop.com/university/essay?knowledge_id=6837847978411778&default_language=zh-CN",
            "source_file": "reference-sources/" + target.name, "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            "route": "中国大陆直邮 → " + name + "全境", "checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "note": "头程仅对应原表跨境物流成本，按实重、每10g进位，不包含各地区尾程、关税及其他商家支出。表内注明报价不含SST。文件版本与国家子表生效日期分别列出；实际计费重、特殊品类、超规品和临时价格测试仍需核对账单。"}
    (root / ("data/" + card["market"].lower() + "-freight-rate.json")).write_text(json.dumps(card, ensure_ascii=False, indent=2) + "\n")
    print(f'{card["market"]} {card["currency"]} {card["service"]}: {card["verification_status"]}，国家子表上限 {card["max_weight_g"]}g。')
