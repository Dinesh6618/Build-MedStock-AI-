from fastapi import APIRouter

from . import admin, auth, hospitals, intelligence, inventory, operations

api_router = APIRouter(prefix="/api")
api_router.include_router(auth.router)
api_router.include_router(hospitals.router)
api_router.include_router(inventory.catalog_router)
api_router.include_router(inventory.router)
api_router.include_router(intelligence.router)
api_router.include_router(operations.router)
api_router.include_router(admin.router)
