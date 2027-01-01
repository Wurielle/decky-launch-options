@echo off
setlocal DisableDelayedExpansion
if not exist "%~dp0python\python.exe" goto fallback
if not exist "%~dp0run.py" goto fallback
if not exist "%~dp0shared.py" goto fallback
"%~dp0python\python.exe" -IB "%~dp0run.py" %*
exit /b %errorlevel%
:fallback
%*
exit /b %errorlevel%
