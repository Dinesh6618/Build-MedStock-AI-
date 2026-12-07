"""Command-line seeding of the SIMULATED MedStock AI demo dataset.

    python seed.py            # seed only if the database is empty
    python seed.py --reset    # wipe everything and regenerate
"""
import argparse
import sys

from sqlalchemy import func

from app.database import Base, SessionLocal, engine
from app.main import run_migrations
from app.models import User
from app.seed import reset_and_seed, seed


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--reset", action="store_true", help="delete all data and regenerate the demo dataset")
    args = parser.parse_args()

    run_migrations()
    with SessionLocal() as db:
        existing = db.query(func.count(User.id)).scalar() or 0
        if existing and not args.reset:
            print("Database already contains data. Use --reset to wipe and regenerate.")
            return 0
        summary = reset_and_seed(db) if args.reset else seed(db)
    print("Seeded SIMULATED demo data:")
    for key, value in summary.items():
        print(f"  {key}: {value}")
    print("\nDemo login: superadmin@medstock.demo / MedStock@2026")
    return 0


if __name__ == "__main__":
    sys.exit(main())
