# PSWorkbench:Title=Название сценария
# PSWorkbench:Target=directory
# Удалите строку Target, если сценарий не принимает целевой путь.

<#
.SYNOPSIS
    Краткое описание назначения сценария.
.DESCRIPTION
    Условия работы, ограничения и ожидаемый результат.
.PARAMETER Name
    Описание соответствующего параметра. Замените Name его исходным именем.
#>

[CmdletBinding()]
param(
    # Объявите только необходимые параметры. Удалите неиспользуемые примеры
    # синтаксиса ниже, а между фактическими параметрами поставьте запятые.
    # [Parameter(Mandatory = $true)]
    # [string]$Path,
    # [switch]$Recurse,
    # [bool]$Enabled = $true,
    # [ValidateSet('Value1', 'Value2')]
    # [string]$Mode = 'Value1',
    # [ValidateRange(1, 100)]
    # [int]$Count = 1
)

# 1. Проверка входных данных и необходимых условий.
# 2. Основная логика сценария.
# 3. Вывод результата и диагностики через потоки PowerShell.
# При ошибке используйте throw либо Write-Error по смыслу операции.
