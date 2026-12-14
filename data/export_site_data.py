"""Write the public product catalog for the website (web/data/products.json).

The site shows only what the chatbot can also find: the same public catalog that build_kb.py puts in
the knowledge base. Run after generate.py whenever the catalog changes:
    cd data && python3 export_site_data.py
"""
import json
import pathlib

HERE = pathlib.Path(__file__).parent
SRC = HERE / "generated" / "products_public.json"
OUT = HERE.parent / "web" / "data" / "products.json"
FIELDS = ["sku", "name", "tier", "varietal", "vintage", "price_usd", "abv", "bottle_ml", "in_stock"]

products = [{k: p[k] for k in FIELDS} for p in json.loads(SRC.read_text())]
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(products, ensure_ascii=False, indent=1) + "\n")
print(f"wrote {len(products)} products to {OUT.relative_to(HERE.parent)}")
