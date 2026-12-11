# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec file for Sigilweaver Loom Backend

Builds a one-folder server: dist/loom-server/ holds the loom-server executable
(loom-server.exe on Windows) and an _internal/ folder with Python and the
dependencies. A one-folder build starts without unpacking itself to a temporary
folder first, and every library in it can be signed where it ships. Desktop
Full builds bundle the whole folder (see scripts/build.py).
"""

import sys
from pathlib import Path

block_cipher = None

# Determine paths
spec_root = Path(SPECPATH)

a = Analysis(
    ['app/main.py'],
    pathex=[str(spec_root)],
    binaries=[],
    datas=[
        ('app', 'app'),  # Include all app code
    ],
    hiddenimports=[
        # FastAPI/Uvicorn requirements
        'uvicorn.logging',
        'uvicorn.loops',
        'uvicorn.loops.auto',
        'uvicorn.protocols',
        'uvicorn.protocols.http',
        'uvicorn.protocols.http.auto',
        'uvicorn.protocols.websockets',
        'uvicorn.protocols.websockets.auto',
        'uvicorn.lifespan',
        'uvicorn.lifespan.on',
        
        # Polars
        'polars',
        'polars._utils',
        
        # FastAPI
        'fastapi',
        'starlette',
        'pydantic',
        'pydantic_core',
        
        # Excel support
        'fastexcel',
        'fastexcel._fastexcel',
        'xlsxwriter',
        
        # Database/SQL support
        'connectorx',
        
        # Other dependencies
        'multipart',
        'python_multipart',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        'pytest',
        'mypy',
        'ruff',
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,  # the libraries go in the folder (COLLECT below)
    name='loom-server',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    # No UPX: a compressed library cannot keep a code signature on macOS.
    upx=False,
    console=True,  # MUST be True for uvicorn logging to work on Windows
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=None,
)

# scripts/build.py and the CI workflows expect dist/loom-server/loom-server[.exe].
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='loom-server',
)
