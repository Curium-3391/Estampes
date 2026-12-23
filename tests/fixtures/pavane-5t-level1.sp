* reference_5t OTA（Level-1 模型；由 payload_to_netlist_text 產生，供 seed_netlist 匯入範例）
.subckt imported_ota INP INM OUT VDD VSS
Mu1_ml MIRR INP TAIL VSS NMOS_OTA W=80u L=0.35u
Mu1_mr OUT INM TAIL VSS NMOS_OTA W=80u L=0.35u
Mu2_mref MIRR MIRR VDD VDD PMOS_OTA W=10u L=0.35u
Mu2_mout OUT MIRR VDD VDD PMOS_OTA W=10u L=0.35u
Iu3_i TAIL VSS DC 10u
.ends
