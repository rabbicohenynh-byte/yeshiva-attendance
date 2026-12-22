import os, sys, tempfile
os.environ["ATTENDANCE_DATA"]=tempfile.mkdtemp(); os.environ["ATTENDANCE_SCHEDULER"]="0"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import demo_data
from app import app
from models import *
import fitz
c=app.test_client()
r=c.post("/login",data={"username":"admin","password":"password123"}); assert r.status_code in (302,200)
for q in ["?class_id=1&range=month","?class_id=1&range=lastmonth","?class_id=1&range=week","?class_id=1&range=custom&start=2026-11-01&end=2026-11-15"]:
    r=c.get("/reports"+q); assert r.status_code==200, q; assert b"school day" in r.data
assert c.get("/reports/print").status_code==200
out=tempfile.mkdtemp()+"/"
db=SessionLocal(); last=max(d for (d,) in db.query(Attendance.day).distinct())
for name,q in [("daily",f"range=day&day={last}&kind=daily"),("month",f"range=month&month={last:%Y-%m}&kind=summary"),
               ("week_one",f"range=week&day={last}&kind=both&teacher_id=1"),("custom",f"range=custom&start=2026-11-01&end=2026-11-30&session=PM&kind=summary")]:
    r=c.get("/reports/print?go=1&"+q); assert r.status_code==200 and r.data[:4]==b"%PDF", (name, r.status_code, r.data[:300])
    doc=fitz.open(stream=r.data,filetype="pdf"); print(name, doc.page_count, "pages")
    doc[0].get_pixmap(dpi=70).save(out+f"rep_{name}.png")
# teacher only sees self
c2=app.test_client(); c2.post("/login",data={"username":"smith","password":"teacher123"})
r=c2.get("/reports/print"); assert r.status_code==200
names=[t.full_name for t in db.query(Teacher)]
print("teacher sees", [n for n in names if n.encode() in r.data])
r=c2.get(f"/reports/print?go=1&range=day&day={last}&teacher_id=2&teacher_id=3"); d=fitz.open(stream=r.data,filetype="pdf")
print("teacher pdf text:", d[0].get_text()[:120].replace("\n"," | "))
print("ok")
