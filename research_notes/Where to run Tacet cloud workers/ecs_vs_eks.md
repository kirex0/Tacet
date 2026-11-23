# Amazon ECS versus Amazon EKS for Tacet worker containers — state as of 2026-11-23

DRAFT IN PROGRESS (first pass saved early; sections are being filled in).

Conventions: **(FH)** = read first-hand today (2026-11-23) on the primary page or file; **(EX)** = search excerpt only; **(UNVERIFIED)** = background knowledge not confirmed today.

## Cost (raw price data captured first-hand; arithmetic to follow)

### Cited Findings
- AWS Price List bulk API was reachable. EKS offer file publication date 2026-11-11, ECS offer file 2026-11-11, EC2 offer file 2026-11-23; all rates below have effective date 2026-11-01, us-east-1 (FH) — [EKS offer](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEKS/current/us-east-1/index.json), [ECS offer](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/us-east-1/index.json), [EC2 offer CSV](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/us-east-1/index.csv)
- EKS cluster: $0.10/h standard support; extended support +$0.50/h = $0.60/h (FH, price list + [EKS pricing](https://aws.amazon.com/eks/pricing/))
- EKS Auto Mode management fee per instance-hour: c7g.2xlarge $0.0348; m7g.xlarge $0.01958; m7g.2xlarge $0.03917; m7i.2xlarge $0.04838; m8g.2xlarge $0.04308; c7i.2xlarge $0.04284 (FH, EKS offer)
- ECS Managed Instances management fee per instance-hour: c7g.2xlarge $0.0348; m7g.xlarge $0.019584; m7g.2xlarge $0.039168; m7i.2xlarge $0.048384; m8g.2xlarge $0.04308; c7i.2xlarge $0.04284 (FH, ECS offer) — identical to EKS Auto Mode, both = 12% of EC2 On-Demand
- EC2 On-Demand Linux: c7g.2xlarge $0.2900; m7g.large $0.0816; m7g.xlarge $0.1632; m7g.2xlarge $0.3264; m7g.4xlarge $0.6528; m7i.2xlarge $0.4032; m8g.2xlarge $0.35904; c7i.2xlarge $0.3570; t4g.medium $0.0336 (FH, EC2 offer)
- Fargate: x86 $0.04048/vCPU-h, $0.004445/GB-h; ARM $0.03238/vCPU-h, $0.00356/GB-h; ephemeral storage $0.000111/GB-h (FH, ECS offer; the EKS offer lists the same x86 rates for EKS on Fargate)
- ECS control plane: no charge (ECS-EC2 metering rows are $0.00); ECS Anywhere $0.01025 per instance-hour (FH, ECS offer)
