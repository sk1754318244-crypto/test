"""Read-only extraction of the downloaded official workbook, preserving the source file."""
import datetime, hashlib, json, pathlib, shutil, sys, zipfile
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
    sg = cells("xl/worksheets/sheet7.xml")
    assert sg["C3"] == "SGD" and sg["B19"] == "100"
    first, price, step_price = float(summary["E14"]), float(summary["F14"]), float(summary["G14"])
    assert abs(float(sg["C19"]) - (price + 6 * step_price)) < 1e-8
    effective = (datetime.datetime(1899, 12, 30) + datetime.timedelta(days=float(sg["C2"]))).date().isoformat()
version = source.stem[-8:]
assert len(version) == 8 and version.isdigit()
version_date = datetime.datetime.strptime(version, "%Y%m%d").date().isoformat()
target = root / "output/rankings/reference-sources" / ("tiktok-sg-" + version + ".xlsx")
target.parent.mkdir(parents=True, exist_ok=True)
if target.exists() and target.read_bytes() != source.read_bytes():
    raise ValueError("同版本来源文件不同，拒绝覆盖")
if not target.exists():
    shutil.copy2(source, target)
card = {"version": version_date, "source_url": "https://seller.tiktokglobalshop.com/university/essay?knowledge_id=6837847978411778&default_language=zh-CN",
        "source_file": "reference-sources/" + target.name, "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        "source_sheet": "价卡!A14:K14 / 新加坡!B9:H3009", "sheet_effective_date": effective,
        "currency": "SGD", "route": "中国大陆直邮 → 新加坡全境", "service": "Standard", "first_weight_g": first,
        "first_price": price, "step_g": 10, "step_price": step_price, "max_weight_g": 30000,
        "checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "note": "头程对应原表跨境物流成本（藏价），按实重、每10g进位。文件版本与新加坡页生效日期分别列出；并非实时结算价。表内买家运费为零，不代表商家尾程成本为零。报价不含表内注明的SST，特殊品类、超规品与实际账单仍需核对。"}
(root / "data").mkdir(exist_ok=True)
(root / "data/sg-freight-rate.json").write_text(json.dumps(card, ensure_ascii=False, indent=2) + "\n")
print(json.dumps(card, ensure_ascii=False))
